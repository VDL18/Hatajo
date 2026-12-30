/**
 * Hatajo (Control Ganadero) — Módulo Termo de Semen y Nitrógeno
 * Inventario de pajillas por movimientos (sin stock_actual persistido) y control calibrado de nitrógeno.
 * Cero dependencias externas · ES6+ estándar · Rutas estrictamente relativas
 */
(function (global) {
  'use strict';

  const DB = global.CG_DB;
  if (!DB) {
    throw new Error('El módulo de base de datos (CG_DB) no está disponible para Termo.');
  }

  /* ========================================================================
     Constantes de Dominio
     ======================================================================== */

  const TIPO_LOTE = 'lote_pajillas';
  const TIPO_MOVIMIENTO = 'movimiento_pajilla';
  const TIPO_NITROGENO = 'control_nitrogeno';
  const TIPO_RECARGA_NITROGENO = 'recarga_nitrogeno';

  const TIPOS_SEMEN = Object.freeze([
    'Convencional',
    'Sexado hembra',
    'Sexado macho'
  ]);

  const SUBTIPOS_MOVIMIENTO = Object.freeze([
    'entrada',
    'ia',
    'merma',
    'ajuste'
  ]);

  const SUBTIPO_LABELS = Object.freeze({
    entrada: 'Entrada',
    ia: 'IA',
    merma: 'Merma',
    ajuste: 'Ajuste'
  });

  const CANASTILLAS = Object.freeze([1, 2, 3, 4, 5, 6]);

  const BREED_SUGGESTIONS = Object.freeze([
    'Brahman',
    'Cebú',
    'Simmental',
    'Gyr',
    'Girolando',
    'Holstein',
    'Angus',
    'Brangus',
    'Nelore',
    'Pardo Suizo',
    'Jersey',
    'Senepol',
    'Cruce Comercial'
  ]);

  const PERIOD_OPTIONS = Object.freeze([
    { id: '90d', label: '90 días', days: 90 },
    { id: '365d', label: '365 días', days: 365 },
    { id: 'all', label: 'Todo', days: null }
  ]);

  const EPS = 1e-9;
  const MIN_DAYS_FOR_RATE = 3;
  const VACUUM_FACTOR = 1.6;
  const VACUUM_MIN_DEFICIT_CM = 3;
  const RATE_WINDOW_SIZE = 3;
  const MAX_LITROS_RECARGA = 500;
  const COP_PLAIN_REGEX = /^\d+$/;
  const COP_THOUSANDS_REGEX = /^[1-9]\d{0,2}(\.\d{3})+$/;
  const LITROS_REGEX = /^\d+([.,]\d{1,2})?$/;
  const RECARGAS_PREVIEW_LIMIT = 8;
  const COMPRAS_PREVIEW_LIMIT = 6;
  const TERMO_PANEL_OVERLAY_TYPE = 'termo-panel';
  const TERMO_FORMS_SELECTOR = '#form-termo-lote, #form-termo-movimiento, #form-termo-edit-entrada, #form-termo-recarga, #form-termo-nitrogeno, #form-termo-config';

  /* ========================================================================
     Estado Interno y Puente con app.js
     ======================================================================== */

  let host = {
    navigateToView: () => {},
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
    pushOverlay: () => null,
    notifyOverlayClosed: () => false,
    openConfirmModal: () => {},
    navigateBackOrTo: (viewId, _params, opts) => host.navigateToView(viewId, opts)
  };

  const state = {
    loaded: false,
    viewSession: 0,
    focusTimer: null,
    panelInstanceId: 0,
    lotes: [],
    allLotesById: new Map(),
    movimientos: [],
    nitrogeno: [],
    recargasNitrogeno: [],
    reproConfig: DB.normalizeReproConfig(DB.DEFAULT_REPRO_CONFIG),

    // Filtros y paneles desplegables
    summaryPeriod: '90d',
    filterCanastilla: 'Todas',
    searchQuery: '',
    expandedLoteHistoryIds: new Set(),
    nitroHistoryOpen: false,
    recargasShowAll: false,
    comprasShowAll: false,

    // Formulario inline activo (solo uno a la vez)
    // null | 'lote-form' | 'mov-form' | 'nitro-form' | 'config-form' | 'recarga-form' | 'edit-entrada-form'
    activePanel: null,
    editingLoteId: null,
    editingRecargaId: null,
    editingMovId: null,
    editEntradaContext: null, // null | 'lote' | 'compras'
    movLoteId: null,
    nitroEsRecarga: false,
    formDraft: null,
    formInitialSnapshot: '',
    formError: '',
    isSaving: false,
    isDeleting: false,

    // Avisos transitorios
    termoNotice: '',
    nitroNotice: '',
    recargaNotice: ''
  };

  let searchDebounceTimer = null;
  let boundContainerEl = null;

  /* ========================================================================
     Utilidades Puras (Fechas Locales, Texto, Moneda y Redondeo)
     ======================================================================== */

  function esc(val) {
    return host.escapeHTML(val);
  }

  function round1(num) {
    return Math.round(Number(num) * 10) / 10;
  }

  function round2(num) {
    return Math.round(Number(num) * 100) / 100;
  }

  function round3(num) {
    return Math.round(Number(num) * 1000) / 1000;
  }

  function normalizeSearchText(str) {
    return String(str === null || typeof str === 'undefined' ? '' : str)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
  }

  function getTodayLocalISO(now = new Date()) {
    const dt = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function parseLocalDateParts(isoDate) {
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

  function addCalendarDays(isoDate, deltaDays) {
    const parts = parseLocalDateParts(isoDate);
    if (!parts) return '';
    const offset = Number(deltaDays);
    if (!Number.isFinite(offset)) return '';
    const dt = new Date(parts.y, parts.m - 1, parts.d + Math.trunc(offset));
    if (Number.isNaN(dt.getTime())) return '';
    return getTodayLocalISO(dt);
  }

  function diffCalendarDays(startISO, endISO) {
    const a = parseLocalDateParts(startISO);
    const b = parseLocalDateParts(endISO);
    if (!a || !b) return null;
    const utcA = Date.UTC(a.y, a.m - 1, a.d);
    const utcB = Date.UTC(b.y, b.m - 1, b.d);
    return Math.round((utcB - utcA) / 86400000);
  }

  function formatDateDisplay(isoDate) {
    const parts = parseLocalDateParts(isoDate);
    if (!parts) return isoDate ? String(isoDate) : '';
    const dt = new Date(parts.y, parts.m - 1, parts.d);
    return dt.toLocaleDateString('es-CO', {
      year: 'numeric',
      month: 'short',
      day: '2-digit'
    });
  }

  function formatThousandsCOP(num) {
    const intVal = Math.round(Number(num));
    if (!Number.isFinite(intVal)) return '0';
    const sign = intVal < 0 ? '-' : '';
    const digits = String(Math.abs(intVal));
    return sign + digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  }

  function validateCOPInput(raw, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const required = Boolean(opts.required);
    const label = opts.label || 'El monto';

    if (raw === null || typeof raw === 'undefined') {
      if (required) {
        return { valid: false, value: null, error: `${label} es obligatorio en pesos colombianos (COP).` };
      }
      return { valid: true, value: null, error: '' };
    }

    if (typeof raw === 'number') {
      if (!Number.isSafeInteger(raw) || raw <= 0) {
        return { valid: false, value: null, error: `${label} debe ser un entero positivo en COP sin decimales.` };
      }
      return { valid: true, value: raw, error: '' };
    }

    if (typeof raw !== 'string') {
      return { valid: false, value: null, error: `${label} debe ser un entero positivo en COP sin decimales ni comas (ej. 25000 o 25.000).` };
    }

    const trimmed = raw.trim();
    if (trimmed === '') {
      if (required) {
        return { valid: false, value: null, error: `${label} es obligatorio en pesos colombianos (COP).` };
      }
      return { valid: true, value: null, error: '' };
    }

    if (!COP_PLAIN_REGEX.test(trimmed) && !COP_THOUSANDS_REGEX.test(trimmed)) {
      return {
        valid: false,
        value: null,
        error: `${label} debe ser un entero positivo en COP sin decimales ni comas (ej. 25000 o 25.000).`
      };
    }

    const digits = trimmed.replace(/\./g, '');
    const num = Number(digits);
    if (!Number.isSafeInteger(num) || num <= 0) {
      return { valid: false, value: null, error: `${label} debe ser mayor que $0 COP.` };
    }

    return { valid: true, value: num, error: '' };
  }

  function parseCOPAmount(raw) {
    const res = validateCOPInput(raw, { required: false });
    return res.valid ? res.value : NaN;
  }

  function getPositiveCOPValue(val) {
    if (val === null || typeof val === 'undefined' || val === '') return null;
    if (typeof val === 'number') {
      if (!Number.isFinite(val) || val <= 0) return null;
      const rounded = Math.round(val);
      return rounded > 0 ? rounded : null;
    }
    if (typeof val === 'string') {
      const check = validateCOPInput(val, { required: false });
      return check.valid ? check.value : null;
    }
    return null;
  }

  function formatCOP(val) {
    if (val === null || typeof val === 'undefined' || val === '') return '';
    const num = Number(val);
    if (!Number.isFinite(num) || num <= 0) return '';
    return '$' + formatThousandsCOP(num);
  }

  function formatCOPOrEmpty(val, fallbackLabel) {
    const formatted = formatCOP(val);
    if (formatted) return formatted;
    return typeof fallbackLabel === 'string' ? fallbackLabel : 'Sin precio';
  }

  function formatCOPTotal(val) {
    const num = Number(val);
    if (!Number.isFinite(num) || num <= 0) return '$0';
    return '$' + formatThousandsCOP(num);
  }

  function parseStrictNonNegativeInt(raw) {
    if (typeof raw === 'number') {
      if (!Number.isSafeInteger(raw) || raw < 0) return null;
      return raw;
    }
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const num = Number(trimmed);
    if (!Number.isSafeInteger(num) || num < 0) return null;
    return num;
  }

  function parseStrictPositiveInt(raw) {
    const val = parseStrictNonNegativeInt(raw);
    if (val === null || val <= 0) return null;
    return val;
  }

  function validateLitrosInput(raw) {
    if (raw === null || typeof raw === 'undefined') {
      return { valid: false, value: null, error: 'Ingrese los litros de nitrógeno recargados.' };
    }

    if (typeof raw === 'number') {
      if (!Number.isFinite(raw) || raw <= 0) {
        return { valid: false, value: null, error: 'Los litros deben ser mayores que 0.' };
      }
      const rounded = round2(raw);
      if (!Number.isFinite(rounded) || rounded <= 0) {
        return { valid: false, value: null, error: 'Los litros deben ser mayores que 0.' };
      }
      if (raw > MAX_LITROS_RECARGA || rounded > MAX_LITROS_RECARGA) {
        return { valid: false, value: null, error: `Los litros no pueden superar ${MAX_LITROS_RECARGA} L por llenada.` };
      }
      return { valid: true, value: rounded, error: '' };
    }

    if (typeof raw !== 'string') {
      return { valid: false, value: null, error: 'Ingrese una cantidad de litros válida (máx. 2 decimales, ej. 12,5).' };
    }

    const trimmed = raw.trim();
    if (trimmed === '') {
      return { valid: false, value: null, error: 'Ingrese los litros de nitrógeno recargados.' };
    }

    if (!LITROS_REGEX.test(trimmed)) {
      return { valid: false, value: null, error: 'Litros inválidos. Use un número positivo con máximo 2 decimales (ej. 12,5 o 20).' };
    }

    const num = Number(trimmed.replace(',', '.'));
    if (!Number.isFinite(num) || num <= 0) {
      return { valid: false, value: null, error: 'Los litros deben ser mayores que 0.' };
    }
    const rounded = round2(num);
    if (!Number.isFinite(rounded) || rounded <= 0) {
      return { valid: false, value: null, error: 'Los litros deben ser mayores que 0.' };
    }

    if (num > MAX_LITROS_RECARGA || rounded > MAX_LITROS_RECARGA) {
      return { valid: false, value: null, error: `Los litros no pueden superar ${MAX_LITROS_RECARGA} L por llenada.` };
    }

    return { valid: true, value: rounded, error: '' };
  }

  function formatLitros(val) {
    const num = Number(val);
    if (!Number.isFinite(num) || num < 0) return '—';
    const r = round2(num);
    if (Number.isInteger(r)) return `${r} L`;
    return `${r.toFixed(2).replace(/0$/, '')} L`;
  }

  function formatLitrosInputValue(val) {
    const num = Number(val);
    if (!Number.isFinite(num) || num <= 0) return '';
    return String(round2(num));
  }

  function formatDecimal(num, decimals = 1) {
    if (!Number.isFinite(Number(num))) return '—';
    return Number(num).toFixed(decimals);
  }

  function formatDaysAgoLabel(days) {
    if (days === null || typeof days === 'undefined') return 'Sin fecha';
    if (days <= 0) return 'Hoy';
    if (days === 1) return 'Hace 1 día';
    return `Hace ${days} días`;
  }

  /* ========================================================================
     Lógica Pura de Pajillas (por movimientos, nunca stock_actual persistido)
     ======================================================================== */

  function calculateMovimientosSum(loteId, movimientos) {
    if (!loteId || !Array.isArray(movimientos)) return 0;
    let total = 0;
    for (let i = 0; i < movimientos.length; i += 1) {
      const m = movimientos[i];
      if (!m || m.deleted === true) continue;
      if (m.tipo !== TIPO_MOVIMIENTO) continue;
      if (m.lote_id !== loteId) continue;
      const qty = Number(m.cantidad);
      if (Number.isFinite(qty)) {
        total += Math.trunc(qty);
      }
    }
    return total;
  }

  function calculateLoteStock(lote, movimientos) {
    if (!lote || typeof lote !== 'object') return 0;
    const rawInit = Number(lote.cantidad_inicial);
    const inicial = Number.isFinite(rawInit) ? Math.trunc(rawInit) : 0;
    return inicial + calculateMovimientosSum(lote.id, movimientos);
  }

  function getLoteStockStatus(stock, umbral = 5) {
    const qty = Number.isFinite(Number(stock)) ? Math.trunc(Number(stock)) : 0;
    const limit = Number.isFinite(Number(umbral)) && Number(umbral) >= 0 ? Math.trunc(Number(umbral)) : 5;
    if (qty < 0) {
      return { code: 'negativo', label: 'Revisar termo' };
    }
    if (qty === 0) {
      return { code: 'agotado', label: 'Agotado' };
    }
    if (qty <= limit) {
      return { code: 'bajo', label: 'Stock bajo' };
    }
    return { code: 'normal', label: 'Disponible' };
  }

  function validateLocalMovement(currentStock, subtipo, signedCantidad) {
    if (!SUBTIPOS_MOVIMIENTO.includes(subtipo)) {
      return { ok: false, error: 'Tipo de movimiento no válido.' };
    }
    const rawQty = Number(signedCantidad);
    if (!Number.isFinite(rawQty) || !Number.isInteger(rawQty) || rawQty === 0) {
      return { ok: false, error: 'La cantidad debe ser un número entero distinto de cero.' };
    }
    if (subtipo === 'entrada' && rawQty <= 0) {
      return { ok: false, error: 'Una entrada debe ser una cantidad positiva.' };
    }
    if ((subtipo === 'merma' || subtipo === 'ia') && rawQty >= 0) {
      return { ok: false, error: `Un movimiento de tipo "${SUBTIPO_LABELS[subtipo]}" debe restar pajillas (valor negativo).` };
    }

    const baseStock = Number.isFinite(Number(currentStock)) ? Math.trunc(Number(currentStock)) : 0;
    const resultingStock = baseStock + rawQty;
    if (resultingStock < 0) {
      if (baseStock < 0) {
        return {
          ok: false,
          error: `El lote está en ${baseStock} por revisión pendiente. No puede quedar aún más negativo; para regularizarlo sume al menos ${Math.abs(baseStock)} pajilla(s).`
        };
      }
      return {
        ok: false,
        error: `No puede dejar el stock en negativo. Disponible actual: ${baseStock} pajilla(s); resultado intentado: ${resultingStock}.`
      };
    }

    return { ok: true, resultingStock };
  }

  function getMovimientosForLote(loteId, movimientosList = state.movimientos) {
    if (!loteId || !Array.isArray(movimientosList)) return [];
    return movimientosList
      .filter((m) => m && m.deleted !== true && m.tipo === TIPO_MOVIMIENTO && m.lote_id === loteId)
      .slice()
      .sort((a, b) => {
        const fa = String(a.fecha || '');
        const fb = String(b.fecha || '');
        if (fa !== fb) return fb.localeCompare(fa);
        const ca = String(a.created_at || '');
        const cb = String(b.created_at || '');
        if (ca !== cb) return cb.localeCompare(ca);
        return String(b.id || '').localeCompare(String(a.id || ''));
      });
  }

  /* ========================================================================
     Lógica Pura de Nitrógeno (Tasa Aprendida + Detección de Pérdida de Vacío)
     ======================================================================== */

  function sortNitrogenoRecords(records) {
    if (!Array.isArray(records)) return [];
    return records
      .filter((r) => (
        r &&
        r.deleted !== true &&
        r.tipo === TIPO_NITROGENO &&
        Number.isFinite(Number(r.nivel_cm)) &&
        parseLocalDateParts(r.fecha) !== null
      ))
      .slice()
      .sort((a, b) => {
        const fa = String(a.fecha || '');
        const fb = String(b.fecha || '');
        if (fa !== fb) return fa.localeCompare(fb);
        const ca = String(a.created_at || '');
        const cb = String(b.created_at || '');
        if (ca !== cb) return ca.localeCompare(cb);
        return String(a.id || '').localeCompare(String(b.id || ''));
      });
  }

  function analyzeNitrogeno(records, reproConfig, todayISO) {
    const cfg = DB.normalizeReproConfig(reproConfig);
    const today = (typeof todayISO === 'string' && parseLocalDateParts(todayISO))
      ? todayISO.trim()
      : getTodayLocalISO();
    const sorted = sortNitrogenoRecords(records);

    const normalRates = [];
    let vacuumAlarmActive = false;
    let vacuumAlarmDetail = null;
    const annotated = [];

    for (let i = 0; i < sorted.length; i += 1) {
      const curr = sorted[i];
      const currNivel = round1(Number(curr.nivel_cm));
      const isRecarga = curr.es_recarga === true;

      if (i === 0) {
        annotated.push({
          record: curr,
          nivelCm: currNivel,
          daysSincePrev: null,
          dropCm: null,
          dailyRate: null,
          expectedRate: null,
          expectedLevel: null,
          status: isRecarga ? 'recarga' : 'primera',
          isAbnormal: false,
          usedForRate: false
        });
        continue;
      }

      const prev = sorted[i - 1];
      const prevNivel = round1(Number(prev.nivel_cm));
      const days = diffCalendarDays(prev.fecha, curr.fecha);
      const drop = prevNivel - currNivel;
      const prevWindow = normalRates.slice(-RATE_WINDOW_SIZE);
      const expectedRate = prevWindow.length > 0
        ? prevWindow.reduce((acc, item) => acc + item.rate, 0) / prevWindow.length
        : cfg.nitrogeno_tasa_default_cm_dia;

      if (isRecarga) {
        // Una recarga nunca se usa para calcular tasa ni apaga una alarma de vacío activa
        annotated.push({
          record: curr,
          nivelCm: currNivel,
          daysSincePrev: days,
          dropCm: round1(drop),
          dailyRate: null,
          expectedRate,
          expectedLevel: null,
          status: 'recarga',
          isAbnormal: false,
          usedForRate: false
        });
        continue;
      }

      if (days === null || days < 0) {
        annotated.push({
          record: curr,
          nivelCm: currNivel,
          daysSincePrev: days,
          dropCm: round1(drop),
          dailyRate: null,
          expectedRate,
          expectedLevel: null,
          status: 'menor_3d',
          isAbnormal: false,
          usedForRate: false
        });
        continue;
      }

      if (drop < -EPS) {
        annotated.push({
          record: curr,
          nivelCm: currNivel,
          daysSincePrev: days,
          dropCm: round1(drop),
          dailyRate: null,
          expectedRate,
          expectedLevel: null,
          status: 'subio_nivel',
          isAbnormal: false,
          usedForRate: false
        });
        continue;
      }

      const cleanDrop = Math.max(0, drop);
      const effectiveDays = Math.max(1, days);
      const dailyDrop = cleanDrop / effectiveDays;
      const expectedLevel = Math.max(0, prevNivel - days * expectedRate);
      const belowExpectedCm = expectedLevel - currNivel;
      const isVacuumAnomaly = (
        dailyDrop > 0 &&
        dailyDrop + EPS >= VACUUM_FACTOR * expectedRate &&
        belowExpectedCm + EPS >= VACUUM_MIN_DEFICIT_CM
      );
      const isManualAbnormal = Boolean(curr.anormal === true || curr.es_anormal === true);

      if (isVacuumAnomaly) {
        vacuumAlarmActive = true;
        vacuumAlarmDetail = {
          fecha: curr.fecha,
          prevFecha: prev.fecha,
          days,
          dropCm: round1(cleanDrop),
          dailyDrop,
          expectedRate,
          expectedLevel: round1(expectedLevel),
          actualCm: currNivel,
          belowExpectedCm: round1(belowExpectedCm)
        };
        annotated.push({
          record: curr,
          nivelCm: currNivel,
          daysSincePrev: days,
          dropCm: round1(cleanDrop),
          dailyRate: dailyDrop,
          expectedRate,
          expectedLevel: round1(expectedLevel),
          belowExpectedCm: round1(belowExpectedCm),
          status: 'anormal_vacio',
          isAbnormal: true,
          usedForRate: false
        });
        continue;
      }

      if (isManualAbnormal) {
        annotated.push({
          record: curr,
          nivelCm: currNivel,
          daysSincePrev: days,
          dropCm: round1(cleanDrop),
          dailyRate: dailyDrop,
          expectedRate,
          expectedLevel: round1(expectedLevel),
          status: 'anormal_manual',
          isAbnormal: true,
          usedForRate: false
        });
        continue;
      }

      if (days < MIN_DAYS_FOR_RATE) {
        annotated.push({
          record: curr,
          nivelCm: currNivel,
          daysSincePrev: days,
          dropCm: round1(cleanDrop),
          dailyRate: null,
          expectedRate,
          expectedLevel: null,
          status: 'menor_3d',
          isAbnormal: false,
          usedForRate: false
        });
        continue;
      }

      // Intervalo normal válido: entra en la tasa y apaga la alarma de vacío si estaba activa
      normalRates.push({ index: i, rate: dailyDrop });
      vacuumAlarmActive = false;
      vacuumAlarmDetail = null;

      annotated.push({
        record: curr,
        nivelCm: currNivel,
        daysSincePrev: days,
        dropCm: round1(cleanDrop),
        dailyRate: dailyDrop,
        expectedRate,
        expectedLevel: round1(expectedLevel),
        status: 'normal',
        isAbnormal: false,
        usedForRate: false
      });
    }

    const lastNormal = normalRates.slice(-RATE_WINDOW_SIZE);
    let rate = cfg.nitrogeno_tasa_default_cm_dia;
    let rateSource = 'default';
    if (lastNormal.length > 0) {
      rate = lastNormal.reduce((acc, item) => acc + item.rate, 0) / lastNormal.length;
      rateSource = 'aprendida';
      lastNormal.forEach((item) => {
        if (annotated[item.index]) {
          annotated[item.index].usedForRate = true;
        }
      });
    }

    const latest = sorted.length > 0 ? sorted[sorted.length - 1] : null;
    let daysSinceLast = null;
    let estimatedCm = null;
    let measuredLowAlert = false;
    let estimatedLowWarning = false;
    let measurementOverdueWarning = false;
    let maxScaleCm = Math.max(40, cfg.nitrogeno_min_cm * 2);

    if (latest) {
      const latestNivel = round1(Number(latest.nivel_cm));
      const rawDays = diffCalendarDays(latest.fecha, today);
      daysSinceLast = rawDays !== null && rawDays > 0 ? rawDays : 0;
      estimatedCm = Math.max(0, latestNivel - daysSinceLast * rate);
      measuredLowAlert = latestNivel <= cfg.nitrogeno_min_cm + EPS;
      estimatedLowWarning = estimatedCm <= cfg.nitrogeno_min_cm + EPS;
      measurementOverdueWarning = daysSinceLast >= cfg.nitrogeno_dias_medicion;
      sorted.forEach((r) => {
        const val = Number(r.nivel_cm) || 0;
        if (val > maxScaleCm) maxScaleCm = val;
      });
    }

    return {
      config: cfg,
      latest,
      daysSinceLast,
      rate,
      rateSource,
      sampleCount: lastNormal.length,
      totalNormalIntervals: normalRates.length,
      estimatedCm,
      maxScaleCm,
      vacuumAlarmActive,
      vacuumAlarmDetail,
      measuredLowAlert,
      estimatedLowWarning,
      measurementOverdueWarning,
      entries: annotated
    };
  }

  /* ========================================================================
     Lógica Pura de Costos, Llenadas de Nitrógeno y Resumen e Inversión
     ======================================================================== */

  function sortRecargasNitrogeno(records) {
    if (!Array.isArray(records)) return [];
    return records
      .filter((r) => (
        r &&
        r.deleted !== true &&
        r.tipo === TIPO_RECARGA_NITROGENO
      ))
      .slice()
      .sort((a, b) => {
        const fa = String(a.fecha || '');
        const fb = String(b.fecha || '');
        if (fa !== fb) return fb.localeCompare(fa);
        const ca = String(a.created_at || '');
        const cb = String(b.created_at || '');
        if (ca !== cb) return cb.localeCompare(ca);
        return String(b.id || '').localeCompare(String(a.id || ''));
      });
  }

  function computeRecargaTotalCOP(recarga) {
    if (!recarga || typeof recarga !== 'object') return null;
    const savedTotal = getPositiveCOPValue(recarga.costo_total_cop);
    if (savedTotal !== null) return savedTotal;
    const litrosCheck = validateLitrosInput(recarga.litros);
    const precio = getPositiveCOPValue(recarga.precio_litro_cop);
    if (litrosCheck.valid && precio !== null) {
      return Math.round(litrosCheck.value * precio);
    }
    return null;
  }

  function getLastNitrogenoPricePerLiter(recargas) {
    const sorted = sortRecargasNitrogeno(recargas);
    for (let i = 0; i < sorted.length; i += 1) {
      const price = getPositiveCOPValue(sorted[i].precio_litro_cop);
      if (price !== null) return price;
    }
    return null;
  }

  function getLoteRefPriceCOP(lote) {
    if (!lote || typeof lote !== 'object') return null;
    const explicit = getPositiveCOPValue(lote.precio_unitario_cop);
    if (explicit !== null) return explicit;
    return getPositiveCOPValue(lote.costo_unitario);
  }

  function getLastLoteUnitPriceCOP(lote, movimientos) {
    if (lote && lote.id && Array.isArray(movimientos)) {
      const movs = getMovimientosForLote(lote.id, movimientos);
      for (let i = 0; i < movs.length; i += 1) {
        const m = movs[i];
        if (m.subtipo !== 'entrada' || Math.trunc(Number(m.cantidad) || 0) <= 0) continue;
        const price = getPositiveCOPValue(m.precio_unitario_cop);
        if (price !== null) return price;
      }
    }
    return getLoteRefPriceCOP(lote);
  }

  function getLastLoteProvider(lote, movimientos) {
    if (lote && lote.id && Array.isArray(movimientos)) {
      const movs = getMovimientosForLote(lote.id, movimientos);
      for (let i = 0; i < movs.length; i += 1) {
        const m = movs[i];
        if (m.subtipo !== 'entrada' || Math.trunc(Number(m.cantidad) || 0) <= 0) continue;
        const prov = String(m.proveedor || '').trim();
        if (prov) return prov;
      }
    }
    return lote ? String(lote.proveedor || '').trim() : '';
  }

  function computeLoteReferenceCost(lote, movimientos) {
    let pricedStraws = 0;
    let pricedCost = 0;
    let pricedEntriesCount = 0;
    let unpricedEntriesCount = 0;

    const refLotePrice = getLoteRefPriceCOP(lote);
    const rawInicial = lote ? Number(lote.cantidad_inicial) : 0;
    const inicial = Number.isFinite(rawInicial) ? Math.trunc(rawInicial) : 0;
    if (inicial > 0 && refLotePrice !== null) {
      pricedStraws += inicial;
      pricedCost += inicial * refLotePrice;
    }

    if (lote && lote.id && Array.isArray(movimientos)) {
      for (let i = 0; i < movimientos.length; i += 1) {
        const m = movimientos[i];
        if (!m || m.deleted === true) continue;
        if (m.tipo !== TIPO_MOVIMIENTO) continue;
        if (m.lote_id !== lote.id) continue;
        if (m.subtipo !== 'entrada') continue;
        const qty = Math.trunc(Number(m.cantidad));
        if (!Number.isFinite(qty) || qty <= 0) continue;
        const price = getPositiveCOPValue(m.precio_unitario_cop);
        if (price !== null) {
          pricedStraws += qty;
          pricedCost += qty * price;
          pricedEntriesCount += 1;
        } else {
          unpricedEntriesCount += 1;
        }
      }
    }

    if (pricedStraws > 0) {
      const unitPriceExact = pricedCost / pricedStraws;
      return {
        unitPriceExact,
        unitPriceCOP: Math.round(unitPriceExact),
        source: pricedEntriesCount > 0 ? 'movimientos' : 'lote',
        pricedStraws,
        pricedEntriesCount,
        unpricedEntriesCount
      };
    }

    if (refLotePrice !== null) {
      return {
        unitPriceExact: refLotePrice,
        unitPriceCOP: refLotePrice,
        source: 'lote',
        pricedStraws: 0,
        pricedEntriesCount: 0,
        unpricedEntriesCount
      };
    }

    return {
      unitPriceExact: null,
      unitPriceCOP: null,
      source: 'none',
      pricedStraws: 0,
      pricedEntriesCount: 0,
      unpricedEntriesCount
    };
  }

  function buildLotesLookupMap(lotesOrMap) {
    if (lotesOrMap instanceof Map) {
      return lotesOrMap;
    }
    const map = new Map();
    if (Array.isArray(lotesOrMap)) {
      for (let i = 0; i < lotesOrMap.length; i += 1) {
        const l = lotesOrMap[i];
        if (l && l.id) map.set(l.id, l);
      }
    }
    return map;
  }

  function getStrawPurchaseHistory(lotesOrMap, movimientos) {
    if (!Array.isArray(movimientos)) return [];
    const lookup = buildLotesLookupMap(lotesOrMap);
    return movimientos
      .filter((m) => (
        m &&
        m.deleted !== true &&
        m.tipo === TIPO_MOVIMIENTO &&
        m.subtipo === 'entrada' &&
        Math.trunc(Number(m.cantidad)) > 0
      ))
      .slice()
      .sort((a, b) => {
        const fa = String(a.fecha || '');
        const fb = String(b.fecha || '');
        if (fa !== fb) return fb.localeCompare(fa);
        const ca = String(a.created_at || '');
        const cb = String(b.created_at || '');
        if (ca !== cb) return cb.localeCompare(ca);
        return String(b.id || '').localeCompare(String(a.id || ''));
      })
      .map((m) => {
        const lote = lookup.get(m.lote_id) || null;
        const qty = Math.trunc(Number(m.cantidad));
        const price = getPositiveCOPValue(m.precio_unitario_cop);
        return {
          id: m.id,
          movimiento: m,
          lote_id: m.lote_id,
          fecha: String(m.fecha || ''),
          toro_nombre: lote ? String(lote.toro_nombre || 'Sin nombre') : 'Lote no encontrado',
          toro_codigo: lote ? String(lote.toro_codigo || '') : '',
          canastilla: lote && CANASTILLAS.includes(Number(lote.canastilla)) ? Number(lote.canastilla) : null,
          loteDeleted: Boolean(lote && lote.deleted === true),
          cantidad: qty,
          precio_unitario_cop: price,
          total_cop: price !== null ? Math.round(qty * price) : null,
          proveedor: String(m.proveedor || '').trim(),
          motivo: String(m.motivo || '').trim()
        };
      });
  }

  function normalizePeriodId(periodo) {
    return (periodo === '365d' || periodo === 'all') ? periodo : '90d';
  }

  function getPeriodMeta(periodo) {
    const id = normalizePeriodId(periodo);
    return PERIOD_OPTIONS.find((p) => p.id === id) || PERIOD_OPTIONS[0];
  }

  function computeTermoSummary(params) {
    const opts = params && typeof params === 'object' ? params : {};
    const periodMeta = getPeriodMeta(opts.periodo);
    const today = (typeof opts.todayISO === 'string' && parseLocalDateParts(opts.todayISO))
      ? opts.todayISO.trim()
      : getTodayLocalISO();
    const minDate = periodMeta.days === null
      ? ''
      : addCalendarDays(today, -periodMeta.days);

    let activeLotes = [];
    let activeMovs = [];
    let activeRecargas = [];

    if (Array.isArray(opts.records)) {
      for (let i = 0; i < opts.records.length; i += 1) {
        const rec = opts.records[i];
        if (!rec || rec.deleted === true) continue;
        if (rec.tipo === TIPO_LOTE) {
          activeLotes.push(rec);
        } else if (rec.tipo === TIPO_MOVIMIENTO) {
          activeMovs.push(rec);
        } else if (rec.tipo === TIPO_RECARGA_NITROGENO) {
          activeRecargas.push(rec);
        }
      }
    } else {
      activeLotes = Array.isArray(opts.lotes)
        ? opts.lotes.filter((r) => r && r.deleted !== true && r.tipo === TIPO_LOTE)
        : [];
      activeMovs = Array.isArray(opts.movimientos)
        ? opts.movimientos.filter((r) => r && r.deleted !== true && r.tipo === TIPO_MOVIMIENTO)
        : [];
      activeRecargas = Array.isArray(opts.recargasNitrogeno)
        ? opts.recargasNitrogeno.filter((r) => r && r.deleted !== true && r.tipo === TIPO_RECARGA_NITROGENO)
        : [];
    }

    const inPeriod = (fecha) => {
      if (periodMeta.id === 'all') return true;
      const clean = typeof fecha === 'string' ? fecha.trim() : '';
      if (!parseLocalDateParts(clean)) return false;
      return clean >= minDate && clean <= today;
    };

    // 1. Nitrógeno en el periodo (solo tipo: 'recarga_nitrogeno')
    let llenadasCount = 0;
    let totalLitrosRaw = 0;
    let litrosConPrecioRaw = 0;
    let totalCostoNitroCOP = 0;
    for (let i = 0; i < activeRecargas.length; i += 1) {
      const r = activeRecargas[i];
      if (!inPeriod(r.fecha)) continue;
      const litrosCheck = validateLitrosInput(r.litros);
      if (!litrosCheck.valid) continue;
      llenadasCount += 1;
      totalLitrosRaw += litrosCheck.value;
      const recTotal = computeRecargaTotalCOP(r);
      if (recTotal !== null) {
        litrosConPrecioRaw += litrosCheck.value;
        totalCostoNitroCOP += recTotal;
      }
    }
    const totalLitros = round2(totalLitrosRaw);
    const litrosConPrecio = round2(litrosConPrecioRaw);
    const precioPromedioLitroExact = (litrosConPrecio > 0 && totalCostoNitroCOP > 0)
      ? (totalCostoNitroCOP / litrosConPrecio)
      : null;

    // 2. Pajillas compradas / entradas en el periodo
    let entradasCount = 0;
    let totalPajillasCompradas = 0;
    let pajillasConPrecio = 0;
    let pajillasSinPrecioCompra = 0;
    let entradasSinPrecioCount = 0;
    let inversionTotalCOP = 0;
    for (let i = 0; i < activeMovs.length; i += 1) {
      const m = activeMovs[i];
      if (m.subtipo !== 'entrada') continue;
      const qty = Math.trunc(Number(m.cantidad));
      if (!Number.isFinite(qty) || qty <= 0) continue;
      if (!inPeriod(m.fecha)) continue;
      entradasCount += 1;
      totalPajillasCompradas += qty;
      const price = getPositiveCOPValue(m.precio_unitario_cop);
      if (price !== null) {
        pajillasConPrecio += qty;
        inversionTotalCOP += Math.round(qty * price);
      } else {
        pajillasSinPrecioCompra += qty;
        entradasSinPrecioCount += 1;
      }
    }

    // 3. Inventario actual en termo (siempre estado vigente, independiente del periodo)
    let totalPajillasDisponibles = 0;
    let lotesConStockCount = 0;
    let pajillasValorizadas = 0;
    let lotesValorizadosCount = 0;
    let pajillasSinPrecioInv = 0;
    let lotesSinPrecioCount = 0;
    let valorFloat = 0;

    for (let i = 0; i < activeLotes.length; i += 1) {
      const lote = activeLotes[i];
      const stock = calculateLoteStock(lote, activeMovs);
      if (stock <= 0) continue;
      totalPajillasDisponibles += stock;
      lotesConStockCount += 1;
      const costInfo = computeLoteReferenceCost(lote, activeMovs);
      if (costInfo.unitPriceExact !== null) {
        pajillasValorizadas += stock;
        lotesValorizadosCount += 1;
        valorFloat += stock * costInfo.unitPriceExact;
      } else {
        pajillasSinPrecioInv += stock;
        lotesSinPrecioCount += 1;
      }
    }

    return {
      periodo: periodMeta.id,
      periodoLabel: periodMeta.label,
      todayISO: today,
      minDate,
      nitrogeno: {
        llenadasCount,
        totalLitros,
        litrosConPrecio,
        totalCostoCOP: Math.round(totalCostoNitroCOP),
        precioPromedioLitroExact,
        precioPromedioLitroCOP: precioPromedioLitroExact !== null ? Math.round(precioPromedioLitroExact) : null
      },
      pajillasCompradas: {
        entradasCount,
        totalPajillas: totalPajillasCompradas,
        pajillasConPrecio,
        pajillasSinPrecio: pajillasSinPrecioCompra,
        entradasSinPrecioCount,
        inversionTotalCOP: Math.round(inversionTotalCOP)
      },
      inventarioActual: {
        totalPajillasDisponibles,
        lotesConStockCount,
        pajillasValorizadas,
        lotesValorizadosCount,
        pajillasSinPrecio: pajillasSinPrecioInv,
        lotesSinPrecioCount,
        valorEstimadoCOP: pajillasValorizadas > 0 ? Math.round(valorFloat) : 0
      }
    };
  }

  /* ========================================================================
     Carga desde ControlGanaderoDB
     ======================================================================== */

  async function reloadFromDB() {
    const [rawRecords, reproConfig] = await Promise.all([
      DB.getAll('termo_semen', { includeDeleted: true }),
      DB.ensureReproConfigSeeded()
    ]);

    const lotes = [];
    const allLotesById = new Map();
    const movimientos = [];
    const nitrogeno = [];
    const recargasNitrogeno = [];

    (rawRecords || []).forEach((rec) => {
      if (!rec) return;
      if (rec.tipo === TIPO_LOTE && rec.id) {
        allLotesById.set(rec.id, rec);
      }
      if (rec.deleted === true) return;
      if (rec.tipo === TIPO_LOTE) {
        lotes.push(rec);
      } else if (rec.tipo === TIPO_MOVIMIENTO) {
        movimientos.push(rec);
      } else if (rec.tipo === TIPO_NITROGENO) {
        nitrogeno.push(rec);
      } else if (rec.tipo === TIPO_RECARGA_NITROGENO) {
        recargasNitrogeno.push(rec);
      }
    });

    lotes.sort((a, b) => {
      const ca = Number(a.canastilla) || 99;
      const cb = Number(b.canastilla) || 99;
      if (ca !== cb) return ca - cb;
      const na = String(a.toro_nombre || '');
      const nb = String(b.toro_nombre || '');
      const cmp = na.localeCompare(nb, 'es-CO', { numeric: true, sensitivity: 'base' });
      if (cmp !== 0) return cmp;
      return String(a.toro_codigo || '').localeCompare(String(b.toro_codigo || ''), 'es-CO', { numeric: true, sensitivity: 'base' });
    });

    state.lotes = lotes;
    state.allLotesById = allLotesById;
    state.movimientos = movimientos;
    state.nitrogeno = nitrogeno;
    state.recargasNitrogeno = sortRecargasNitrogeno(recargasNitrogeno);
    state.reproConfig = DB.normalizeReproConfig(reproConfig);
    state.loaded = true;
  }

  async function ensureLoaded(force = false) {
    if (!state.loaded || force) {
      await reloadFromDB();
    }
  }

  /* ========================================================================
     Borradores de Formularios y Detección de Cambios sin Guardar
     ======================================================================== */

  function getLoteInitialQuantity(lote) {
    if (!lote || typeof lote !== 'object') return 0;
    const raw = Number(lote.cantidad_inicial);
    return Number.isFinite(raw) ? Math.trunc(raw) : 0;
  }

  function getActiveFormId(panel) {
    const map = {
      'lote-form': 'form-termo-lote',
      'mov-form': 'form-termo-movimiento',
      'nitro-form': 'form-termo-nitrogeno',
      'recarga-form': 'form-termo-recarga',
      'edit-entrada-form': 'form-termo-edit-entrada',
      'config-form': 'form-termo-config'
    };
    return map[panel] || '';
  }

  function getActiveFormElement(rootEl) {
    const formId = getActiveFormId(state.activePanel);
    if (!formId) return null;
    if (rootEl && typeof rootEl.querySelector === 'function') {
      const scoped = rootEl.querySelector(`#${formId}`);
      if (scoped) return scoped;
    }
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const byDoc = document.getElementById(formId);
      if (byDoc) return byDoc;
    }
    if (boundContainerEl && typeof boundContainerEl.querySelector === 'function') {
      return boundContainerEl.querySelector(`#${formId}`);
    }
    return null;
  }

  function getActiveLoteCardPanelLoteId() {
    if (state.activePanel === 'mov-form') {
      return state.movLoteId || null;
    }
    if (state.activePanel === 'edit-entrada-form' && state.editEntradaContext === 'lote') {
      const mov = state.editingMovId
        ? state.movimientos.find((m) => m.id === state.editingMovId && m.subtipo === 'entrada') || null
        : null;
      return mov && mov.lote_id ? mov.lote_id : null;
    }
    return null;
  }

  function clearFocusTimer() {
    if (state.focusTimer !== null) {
      clearTimeout(state.focusTimer);
      state.focusTimer = null;
    }
  }

  function createLoteDraft(existingLote = null) {
    if (existingLote) {
      const refPrice = getLoteRefPriceCOP(existingLote);
      const initQty = getLoteInitialQuantity(existingLote);
      return {
        toro_nombre: String(existingLote.toro_nombre || ''),
        toro_codigo: String(existingLote.toro_codigo || ''),
        raza: String(existingLote.raza || ''),
        tipo_semen: TIPOS_SEMEN.includes(existingLote.tipo_semen) ? existingLote.tipo_semen : TIPOS_SEMEN[0],
        canastilla: String(CANASTILLAS.includes(Number(existingLote.canastilla)) ? Number(existingLote.canastilla) : 1),
        baston_gobleta: String(existingLote.baston_gobleta || ''),
        cantidad_inicial: String(initQty > 0 ? initQty : 0),
        fecha: '',
        proveedor: String(existingLote.proveedor || ''),
        precio_unitario_cop: refPrice !== null ? String(refPrice) : '',
        notas: String(existingLote.notas || '')
      };
    }
    return {
      toro_nombre: '',
      toro_codigo: '',
      raza: '',
      tipo_semen: TIPOS_SEMEN[0],
      canastilla: state.filterCanastilla !== 'Todas' ? String(state.filterCanastilla) : '1',
      baston_gobleta: '',
      cantidad_inicial: '0',
      fecha: getTodayLocalISO(),
      proveedor: '',
      precio_unitario_cop: '',
      notas: ''
    };
  }

  function createMovDraft(lote = null, operacion = 'merma') {
    const validOp = (operacion === 'entrada' || operacion === 'ajuste_pos' || operacion === 'ajuste_neg' || operacion === 'merma')
      ? operacion
      : 'merma';
    const lastPrice = lote ? getLastLoteUnitPriceCOP(lote, state.movimientos) : null;
    const lastProvider = lote ? getLastLoteProvider(lote, state.movimientos) : '';
    return {
      operacion: validOp,
      cantidad: '',
      fecha: getTodayLocalISO(),
      precio_unitario_cop: lastPrice !== null ? String(lastPrice) : '',
      proveedor: lastProvider,
      motivo: ''
    };
  }

  function createNitroDraft(esRecarga = false) {
    return {
      fecha: getTodayLocalISO(),
      nivel_cm: '',
      es_recarga: Boolean(esRecarga),
      notas: ''
    };
  }

  function createRecargaDraft(existingRecarga = null) {
    if (existingRecarga) {
      const price = getPositiveCOPValue(existingRecarga.precio_litro_cop);
      return {
        fecha: String(existingRecarga.fecha || getTodayLocalISO()),
        litros: formatLitrosInputValue(existingRecarga.litros),
        precio_litro_cop: price !== null ? String(price) : '',
        proveedor: String(existingRecarga.proveedor || ''),
        notas: String(existingRecarga.notas || '')
      };
    }
    const lastPrice = getLastNitrogenoPricePerLiter(state.recargasNitrogeno);
    return {
      fecha: getTodayLocalISO(),
      litros: '',
      precio_litro_cop: lastPrice !== null ? String(lastPrice) : '',
      proveedor: '',
      notas: ''
    };
  }

  function createEditEntradaDraft(existingMov) {
    const price = existingMov ? getPositiveCOPValue(existingMov.precio_unitario_cop) : null;
    return {
      fecha: existingMov ? String(existingMov.fecha || getTodayLocalISO()) : getTodayLocalISO(),
      precio_unitario_cop: price !== null ? String(price) : '',
      proveedor: existingMov ? String(existingMov.proveedor || '') : '',
      motivo: existingMov ? String(existingMov.motivo || '') : ''
    };
  }

  function createConfigDraft() {
    const cfg = DB.normalizeReproConfig(state.reproConfig);
    return {
      nitrogeno_min_cm: String(cfg.nitrogeno_min_cm),
      nitrogeno_dias_medicion: String(cfg.nitrogeno_dias_medicion),
      nitrogeno_tasa_default_cm_dia: String(cfg.nitrogeno_tasa_default_cm_dia),
      stock_bajo_umbral: String(cfg.stock_bajo_umbral)
    };
  }

  function buildDraftSnapshot(panel, draft) {
    if (!panel || !draft || typeof draft !== 'object') return '';
    return JSON.stringify({ panel, draft });
  }

  function syncDraftFromDOM(rootEl) {
    if (!state.activePanel || !state.formDraft) return;
    const form = getActiveFormElement(rootEl);
    if (!form) return;

    const domInst = typeof form.getAttribute === 'function' ? form.getAttribute('data-panel-instance') : null;
    if (domInst !== null && domInst !== '' && domInst !== String(state.panelInstanceId)) {
      return;
    }

    const val = (id) => {
      const el = form.querySelector(`#${id}`);
      return el ? el.value : '';
    };

    if (state.activePanel === 'lote-form') {
      const initEl = form.querySelector('#termo-lote-cantidad-inicial');
      const prevInit = (state.formDraft && typeof state.formDraft.cantidad_inicial !== 'undefined')
        ? state.formDraft.cantidad_inicial
        : '0';
      state.formDraft = {
        toro_nombre: val('termo-lote-toro'),
        toro_codigo: val('termo-lote-codigo'),
        raza: val('termo-lote-raza'),
        tipo_semen: val('termo-lote-tipo-semen') || TIPOS_SEMEN[0],
        canastilla: val('termo-lote-canastilla') || '1',
        baston_gobleta: val('termo-lote-baston'),
        cantidad_inicial: initEl ? initEl.value : prevInit,
        fecha: state.editingLoteId ? '' : val('termo-lote-fecha'),
        proveedor: val('termo-lote-proveedor'),
        precio_unitario_cop: val('termo-lote-costo'),
        notas: val('termo-lote-notas')
      };
      return;
    }

    if (state.activePanel === 'mov-form') {
      const opRadio = form.querySelector('input[name="termo_mov_operacion"]:checked');
      state.formDraft = {
        operacion: opRadio ? opRadio.value : (state.formDraft.operacion || 'merma'),
        cantidad: val('termo-mov-cantidad'),
        fecha: val('termo-mov-fecha'),
        precio_unitario_cop: val('termo-mov-precio'),
        proveedor: val('termo-mov-proveedor'),
        motivo: val('termo-mov-motivo')
      };
      return;
    }

    if (state.activePanel === 'nitro-form') {
      state.formDraft = {
        fecha: val('termo-nitro-fecha'),
        nivel_cm: val('termo-nitro-nivel'),
        es_recarga: Boolean(state.nitroEsRecarga),
        notas: val('termo-nitro-notas')
      };
      return;
    }

    if (state.activePanel === 'recarga-form') {
      state.formDraft = {
        fecha: val('termo-recarga-fecha'),
        litros: val('termo-recarga-litros'),
        precio_litro_cop: val('termo-recarga-precio'),
        proveedor: val('termo-recarga-proveedor'),
        notas: val('termo-recarga-notas')
      };
      return;
    }

    if (state.activePanel === 'edit-entrada-form') {
      state.formDraft = {
        fecha: val('termo-edit-entrada-fecha'),
        precio_unitario_cop: val('termo-edit-entrada-precio'),
        proveedor: val('termo-edit-entrada-proveedor'),
        motivo: val('termo-edit-entrada-motivo')
      };
      return;
    }

    if (state.activePanel === 'config-form') {
      state.formDraft = {
        nitrogeno_min_cm: val('termo-cfg-min-cm'),
        nitrogeno_dias_medicion: val('termo-cfg-dias-med'),
        nitrogeno_tasa_default_cm_dia: val('termo-cfg-tasa'),
        stock_bajo_umbral: val('termo-cfg-stock-bajo')
      };
    }
  }

  function hasUnsavedChanges() {
    if (!state.activePanel || !state.formDraft) return false;
    syncDraftFromDOM();
    const form = getActiveFormElement();
    if (form && typeof form.querySelectorAll === 'function') {
      const numInputs = form.querySelectorAll('input[type="number"]');
      for (let i = 0; i < numInputs.length; i += 1) {
        const el = numInputs[i];
        if (el && el.validity && el.validity.badInput) {
          return true;
        }
      }
    }
    return buildDraftSnapshot(state.activePanel, state.formDraft) !== state.formInitialSnapshot;
  }

  function discardUnsavedChanges() {
    state.activePanel = null;
    state.editingLoteId = null;
    state.editingRecargaId = null;
    state.editingMovId = null;
    state.editEntradaContext = null;
    state.movLoteId = null;
    state.nitroEsRecarga = false;
    state.formDraft = null;
    state.formInitialSnapshot = '';
    state.formError = '';
  }

  function confirmDiscardIfDirty(onProceed) {
    if (!hasUnsavedChanges()) {
      onProceed();
      return;
    }
    if (typeof host.openConfirmModal !== 'function') {
      onProceed();
      return;
    }
    host.openConfirmModal({
      pushHistory: true,
      unwindBeforeLeave: true,
      title: 'Cambios sin guardar',
      message: 'Tienes cambios sin guardar. ¿Quieres descartarlos?',
      stayLabel: 'Seguir editando',
      leaveLabel: 'Descartar',
      onLeave: () => {
        discardUnsavedChanges();
        onProceed();
      }
    });
  }

  function closeActivePanel(options = {}) {
    clearFocusTimer();
    discardUnsavedChanges();
    if (!(options && options.fromPopState) && typeof host.notifyOverlayClosed === 'function') {
      host.notifyOverlayClosed(TERMO_PANEL_OVERLAY_TYPE, {
        syncHistory: !(options && options.syncHistory === false)
      });
    }
    if (!options || options.rerender !== false) {
      host.rerenderCurrentView(false);
    }
  }

  function handleOverlayClose(options = {}) {
    if (!state.activePanel) return true;
    if (options && options.silent) {
      clearFocusTimer();
      discardUnsavedChanges();
      return true;
    }
    const fromPopState = Boolean(options && options.fromPopState);
    if (hasUnsavedChanges()) {
      if (fromPopState && typeof host.pushOverlay === 'function') {
        host.pushOverlay(TERMO_PANEL_OVERLAY_TYPE, handleOverlayClose);
      }
      if (typeof host.openConfirmModal === 'function') {
        host.openConfirmModal({
          pushHistory: true,
          unwindBeforeLeave: true,
          title: 'Cambios sin guardar',
          message: 'Tienes cambios sin guardar. ¿Quieres descartarlos?',
          stayLabel: 'Seguir editando',
          leaveLabel: 'Descartar',
          onLeave: () => {
            closeActivePanel({ syncHistory: true, rerender: true });
          }
        });
        return false;
      }
    }
    closeActivePanel({
      fromPopState,
      syncHistory: !(options && options.syncHistory === false),
      rerender: true
    });
    return true;
  }

  function openPanel(panel, options = {}) {
    clearFocusTimer();
    discardUnsavedChanges();
    state.panelInstanceId += 1;
    state.termoNotice = '';
    state.nitroNotice = '';
    state.recargaNotice = '';

    if (panel === 'lote-form') {
      const lote = options.editingLoteId
        ? state.lotes.find((l) => l.id === options.editingLoteId) || null
        : null;
      state.activePanel = 'lote-form';
      state.editingLoteId = lote ? lote.id : null;
      state.formDraft = createLoteDraft(lote);
    } else if (panel === 'mov-form') {
      const lote = options.loteId
        ? state.lotes.find((l) => l.id === options.loteId) || null
        : null;
      state.activePanel = 'mov-form';
      state.movLoteId = options.loteId || null;
      state.formDraft = createMovDraft(lote, options.operacion || 'merma');
    } else if (panel === 'nitro-form') {
      state.activePanel = 'nitro-form';
      state.nitroEsRecarga = Boolean(options.esRecarga);
      state.formDraft = createNitroDraft(state.nitroEsRecarga);
    } else if (panel === 'recarga-form') {
      const rec = options.editingRecargaId
        ? state.recargasNitrogeno.find((r) => r.id === options.editingRecargaId) || null
        : null;
      state.activePanel = 'recarga-form';
      state.editingRecargaId = rec ? rec.id : null;
      state.formDraft = createRecargaDraft(rec);
    } else if (panel === 'edit-entrada-form') {
      const mov = options.movId
        ? state.movimientos.find((m) => m.id === options.movId && m.subtipo === 'entrada') || null
        : null;
      if (!mov) return;
      state.activePanel = 'edit-entrada-form';
      state.editingMovId = mov.id;
      state.editEntradaContext = options.context === 'lote' ? 'lote' : 'compras';
      if (state.editEntradaContext === 'lote' && mov.lote_id) {
        state.expandedLoteHistoryIds.add(mov.lote_id);
      }
      state.formDraft = createEditEntradaDraft(mov);
    } else if (panel === 'config-form') {
      state.activePanel = 'config-form';
      state.formDraft = createConfigDraft();
    }

    if (state.activePanel && state.formDraft) {
      state.formInitialSnapshot = buildDraftSnapshot(state.activePanel, state.formDraft);
    }
    if (state.activePanel && typeof host.pushOverlay === 'function') {
      host.pushOverlay(TERMO_PANEL_OVERLAY_TYPE, handleOverlayClose);
    }
    host.rerenderCurrentView(false);
    focusActivePanelFirstInput();
  }

  function focusActivePanelFirstInput() {
    clearFocusTimer();
    if (typeof document === 'undefined' || !state.activePanel) return;
    const session = state.viewSession;
    const targetPanel = state.activePanel;
    state.focusTimer = setTimeout(() => {
      state.focusTimer = null;
      if (session !== state.viewSession || state.activePanel !== targetPanel) return;
      const focusMap = {
        'lote-form': 'termo-lote-toro',
        'mov-form': 'termo-mov-cantidad',
        'nitro-form': 'termo-nitro-nivel',
        'recarga-form': 'termo-recarga-litros',
        'edit-entrada-form': 'termo-edit-entrada-precio',
        'config-form': 'termo-cfg-min-cm'
      };
      const el = document.getElementById(focusMap[targetPanel] || '');
      if (el && typeof el.focus === 'function') {
        el.focus();
      }
    }, 30);
  }

  /* ========================================================================
     Iconos SVG Compactos (heredan color por currentColor)
     ======================================================================== */

  function buildSearchIconSVG() {
    return `
      <svg class="search-box__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="11" cy="11" r="7.5"/>
        <line x1="20.5" y1="20.5" x2="16.4" y2="16.4"/>
      </svg>
    `;
  }

  /* ========================================================================
     Renderizado — Sección Nitrógeno
     ======================================================================== */

  function renderNitrogenoFormHTML() {
    const draft = state.formDraft || createNitroDraft(state.nitroEsRecarga);
    const isRecarga = Boolean(state.nitroEsRecarga);
    const todayISO = getTodayLocalISO();
    return `
      <form id="form-termo-nitrogeno" class="inline-panel termo-form-panel" data-panel-instance="${state.panelInstanceId}" novalidate>
        <h3 class="inline-panel__title">${isRecarga ? 'Registrar recarga de nitrógeno' : 'Medir nivel con regla'}</h3>
        <p class="form-hint">
          ${isRecarga
            ? 'Anote el nivel en centímetros medido con regla después de llenar el termo.'
            : 'Registre la lectura real con regla en centímetros (1 decimal).'}
        </p>

        ${state.formError
          ? `<div class="status-banner status-banner--error" role="alert" style="margin-top:4px;">${esc(state.formError)}</div>`
          : ''}

        <div class="form-grid form-grid--two">
          <div class="form-field">
            <label class="form-label" for="termo-nitro-nivel">Nivel medido (cm)</label>
            <input
              type="number"
              id="termo-nitro-nivel"
              class="form-input form-input--xl"
              inputmode="decimal"
              step="0.1"
              min="0"
              placeholder="Ej. 32.5"
              value="${esc(draft.nivel_cm)}"
              required
            >
          </div>
          <div class="form-field">
            <label class="form-label" for="termo-nitro-fecha">Fecha de medición</label>
            <input
              type="date"
              id="termo-nitro-fecha"
              class="form-input"
              max="${esc(todayISO)}"
              value="${esc(draft.fecha)}"
              required
            >
          </div>
        </div>

        <div class="form-field">
          <label class="form-label" for="termo-nitro-notas">Notas (opcional)</label>
          <textarea
            id="termo-nitro-notas"
            class="form-input form-textarea termo-textarea--compact"
            maxlength="240"
            placeholder="${isRecarga ? 'Proveedor, litros recargados o novedades del termo' : 'Observaciones de tapa, escarcha o regla'}"
          >${esc(draft.notas)}</textarea>
        </div>

        <div class="btn-row">
          <button type="submit" id="btn-save-termo-nitro" class="btn ${isRecarga ? 'btn--earth' : 'btn--primary'}"${state.isSaving ? ' disabled' : ''}>
            ${isRecarga ? 'Guardar recarga' : 'Guardar medición'}
          </button>
          <button type="button" class="btn btn--secondary" data-action="termo-cancel-panel">Cancelar</button>
        </div>
      </form>
    `;
  }

  function renderConfigFormHTML() {
    const draft = state.formDraft || createConfigDraft();
    return `
      <form id="form-termo-config" class="inline-panel termo-form-panel" data-panel-instance="${state.panelInstanceId}" novalidate>
        <h3 class="inline-panel__title">Ajustes de termo y alertas</h3>
        <p class="form-hint">Estos umbrales se sincronizan en los respaldos junto con los datos de la finca.</p>

        ${state.formError
          ? `<div class="status-banner status-banner--error" role="alert" style="margin-top:4px;">${esc(state.formError)}</div>`
          : ''}

        <div class="form-grid form-grid--two">
          <div class="form-field">
            <label class="form-label" for="termo-cfg-min-cm">Nivel mínimo de nitrógeno (cm)</label>
            <input
              type="number"
              id="termo-cfg-min-cm"
              class="form-input"
              inputmode="decimal"
              step="0.5"
              min="0"
              value="${esc(draft.nitrogeno_min_cm)}"
              required
            >
          </div>
          <div class="form-field">
            <label class="form-label" for="termo-cfg-dias-med">Días entre mediciones</label>
            <input
              type="text"
              id="termo-cfg-dias-med"
              class="form-input"
              inputmode="numeric"
              autocomplete="off"
              value="${esc(draft.nitrogeno_dias_medicion)}"
              required
            >
          </div>
          <div class="form-field">
            <label class="form-label" for="termo-cfg-tasa">Tasa por defecto (cm/día)</label>
            <input
              type="number"
              id="termo-cfg-tasa"
              class="form-input"
              inputmode="decimal"
              step="0.01"
              min="0.01"
              value="${esc(draft.nitrogeno_tasa_default_cm_dia)}"
              required
            >
          </div>
          <div class="form-field">
            <label class="form-label" for="termo-cfg-stock-bajo">Umbral de stock bajo (pajillas)</label>
            <input
              type="text"
              id="termo-cfg-stock-bajo"
              class="form-input"
              inputmode="numeric"
              autocomplete="off"
              value="${esc(draft.stock_bajo_umbral)}"
              required
            >
          </div>
        </div>

        <div class="btn-row">
          <button type="submit" id="btn-save-termo-config" class="btn btn--primary"${state.isSaving ? ' disabled' : ''}>
            Guardar ajustes
          </button>
          <button type="button" class="btn btn--secondary" data-action="termo-cancel-panel">Cancelar</button>
        </div>
      </form>
    `;
  }

  function buildNitroStatusTagHTML(entry) {
    if (entry.status === 'recarga') {
      return '<span class="termo-tag termo-tag--earth">Recarga</span>';
    }
    if (entry.status === 'anormal_vacio') {
      return '<span class="termo-tag termo-tag--danger">Anormal (excluida)</span>';
    }
    if (entry.status === 'anormal_manual') {
      return '<span class="termo-tag termo-tag--danger">Anormal (excluida)</span>';
    }
    if (entry.status === 'menor_3d') {
      return '<span class="termo-tag">Intervalo &lt; 3 días</span>';
    }
    if (entry.status === 'subio_nivel') {
      return '<span class="termo-tag">Subió nivel</span>';
    }
    if (entry.status === 'primera') {
      return '<span class="termo-tag">Inicial</span>';
    }
    if (entry.usedForRate) {
      return '<span class="termo-tag termo-tag--ok">En tasa</span>';
    }
    return '<span class="termo-tag">Medición</span>';
  }

  function renderNitrogenoHistoryHTML(analysis) {
    const items = analysis.entries.slice().reverse();
    if (items.length === 0) {
      return '<p class="form-hint termo-history-empty">Aún no hay mediciones ni recargas registradas.</p>';
    }

    const rowsHTML = items.map((entry) => {
      const r = entry.record;
      const metaParts = [];
      if (entry.daysSincePrev !== null && entry.daysSincePrev >= 0) {
        metaParts.push(`${entry.daysSincePrev} d desde anterior`);
      }
      if (entry.dailyRate !== null && Number.isFinite(entry.dailyRate) && entry.status !== 'recarga') {
        metaParts.push(`-${formatDecimal(entry.dropCm, 1)} cm (${formatDecimal(entry.dailyRate, 2)} cm/d)`);
      }
      if (entry.status === 'anormal_vacio' && Number.isFinite(entry.belowExpectedCm)) {
        metaParts.push(`${formatDecimal(entry.belowExpectedCm, 1)} cm bajo lo esperado`);
      }
      return `
        <li class="termo-history-item${entry.isAbnormal ? ' termo-history-item--danger' : ''}">
          <div class="termo-history-item__main">
            <div class="termo-history-item__top">
              <strong class="termo-history-item__val">${formatDecimal(entry.nivelCm, 1)} cm</strong>
              <span class="termo-history-item__date">${esc(formatDateDisplay(r.fecha))}</span>
              ${buildNitroStatusTagHTML(entry)}
            </div>
            ${metaParts.length > 0 ? `<div class="termo-history-item__meta">${esc(metaParts.join(' · '))}</div>` : ''}
            ${r.notas ? `<div class="termo-history-item__note">${esc(r.notas)}</div>` : ''}
          </div>
          <button
            type="button"
            class="btn btn--danger-outline btn--sm termo-history-item__del no-print"
            data-delete-nitro="${esc(r.id)}"
            aria-label="Eliminar medición del ${esc(r.fecha)}"
            ${state.isSaving || state.isDeleting ? ' disabled' : ''}
          >
            Eliminar
          </button>
        </li>
      `;
    }).join('');

    return `<ul class="termo-history-list">${rowsHTML}</ul>`;
  }

  function renderNitrogenoCardHTML(analysis) {
    const cfg = analysis.config;
    const hasData = Boolean(analysis.latest);
    const estText = hasData ? `~${formatDecimal(analysis.estimatedCm, 1)} cm` : 'Sin mediciones';
    const estPct = hasData
      ? Math.max(0, Math.min(100, (analysis.estimatedCm / analysis.maxScaleCm) * 100))
      : 0;
    const minPct = Math.max(0, Math.min(100, (cfg.nitrogeno_min_cm / analysis.maxScaleCm) * 100));

    let fillClass = 'termo-level-bar__fill';
    if (analysis.vacuumAlarmActive || analysis.measuredLowAlert) {
      fillClass += ' termo-level-bar__fill--danger';
    } else if (analysis.estimatedLowWarning || analysis.measurementOverdueWarning) {
      fillClass += ' termo-level-bar__fill--warn';
    }

    const rateDesc = analysis.rateSource === 'aprendida'
      ? `${formatDecimal(analysis.rate, 2)} cm/día (aprendida · últimos ${analysis.sampleCount})`
      : `${formatDecimal(analysis.rate, 2)} cm/día (por defecto · sin datos suficientes)`;

    const latestNivel = hasData ? round1(Number(analysis.latest.nivel_cm)) : 0;
    const latestTipo = hasData && analysis.latest.es_recarga ? 'Recarga' : 'Regla';

    const alertsHTML = [];
    if (analysis.vacuumAlarmActive && analysis.vacuumAlarmDetail) {
      const d = analysis.vacuumAlarmDetail;
      const daysLabel = d.days === 0
        ? 'el mismo día'
        : `en ${d.days} ${d.days === 1 ? 'día' : 'días'}`;
      alertsHTML.push(`
        <div class="termo-alert termo-alert--danger" role="alert">
          <strong>Posible pérdida de vacío del termo</strong>
          <div class="termo-alert__body">
            El ${esc(formatDateDisplay(d.fecha))} cayó ${formatDecimal(d.dropCm, 1)} cm ${daysLabel}
            (${formatDecimal(d.dailyDrop, 2)} cm/día frente a ${formatDecimal(d.expectedRate, 2)} cm/día esperados),
            quedando ${formatDecimal(d.belowExpectedCm, 1)} cm por debajo de lo esperado (${formatDecimal(d.actualCm, 1)} cm vs ${formatDecimal(d.expectedLevel, 1)} cm).
            Esta alarma se mantiene hasta registrar una medición normal con regla.
          </div>
        </div>
      `);
    }
    if (hasData && analysis.measuredLowAlert) {
      alertsHTML.push(`
        <div class="termo-alert termo-alert--danger" role="alert">
          <strong>Nivel medido en mínimo o por debajo</strong>
          <div class="termo-alert__body">
            La última medición real fue de ${formatDecimal(latestNivel, 1)} cm (mínimo configurado: ${formatDecimal(cfg.nitrogeno_min_cm, 1)} cm). Programe recarga de inmediato.
          </div>
        </div>
      `);
    } else if (hasData && analysis.estimatedLowWarning) {
      alertsHTML.push(`
        <div class="warning-box termo-alert-gap" role="alert">
          <strong>Nivel estimado bajo el mínimo (${formatDecimal(cfg.nitrogeno_min_cm, 1)} cm)</strong>
          <div class="termo-alert__body">Verifique con regla y prepare recarga de nitrógeno.</div>
        </div>
      `);
    }
    if (hasData && analysis.measurementOverdueWarning) {
      alertsHTML.push(`
        <div class="warning-box termo-alert-gap" role="status">
          <strong>Medición vencida (${analysis.daysSinceLast} días sin regla)</strong>
          <div class="termo-alert__body">Se recomienda medir cada ${cfg.nitrogeno_dias_medicion} día(s).</div>
        </div>
      `);
    }

    return `
      <article class="field-card termo-nitro-card">
        <div class="field-card__header termo-nitro-card__head">
          <div>
            <h2 class="field-card__title">Nivel de nitrógeno</h2>
            <p class="field-card__subtitle">Control calibrado según el consumo real de este termo.</p>
          </div>
          <button
            type="button"
            id="btn-termo-open-config"
            class="btn btn--secondary btn--sm"
            aria-expanded="${state.activePanel === 'config-form' ? 'true' : 'false'}"
          >
            Ajustes
          </button>
        </div>

        ${state.nitroNotice
          ? `<div class="status-banner status-banner--ok termo-notice" role="status">${esc(state.nitroNotice)}</div>`
          : ''}

        ${alertsHTML.join('')}

        <div class="termo-nitro-reading">
          <div class="termo-nitro-reading__top">
            <span class="termo-nitro-reading__value">${esc(estText)}</span>
            ${hasData ? '<span class="termo-nitro-reading__tag">(estimado)</span>' : ''}
          </div>
          <p class="termo-nitro-disclaimer">No reemplaza la medición con regla</p>
        </div>

        <div
          class="termo-level-bar"
          role="progressbar"
          aria-label="Nivel estimado de nitrógeno"
          aria-valuemin="0"
          aria-valuemax="${Math.round(analysis.maxScaleCm)}"
          aria-valuenow="${hasData ? Math.round(analysis.estimatedCm * 10) / 10 : 0}"
        >
          <div class="${fillClass}" style="width: ${estPct.toFixed(1)}%;"></div>
          <div class="termo-level-bar__min-mark" style="left: ${minPct.toFixed(1)}%;" title="Mínimo ${formatDecimal(cfg.nitrogeno_min_cm, 1)} cm"></div>
        </div>
        <div class="termo-level-legend">
          <span>0 cm</span>
          <span>Mín. ${formatDecimal(cfg.nitrogeno_min_cm, 1)} cm</span>
          <span>${Math.round(analysis.maxScaleCm)} cm</span>
        </div>

        <dl class="termo-nitro-stats">
          <div class="termo-nitro-stat">
            <dt>Última medición real</dt>
            <dd>
              ${hasData
                ? `${formatDecimal(latestNivel, 1)} cm · ${esc(formatDaysAgoLabel(analysis.daysSinceLast))} (${esc(formatDateDisplay(analysis.latest.fecha))} · ${latestTipo})`
                : 'Registre la primera lectura con regla'}
            </dd>
          </div>
          <div class="termo-nitro-stat">
            <dt>Tasa de evaporación</dt>
            <dd>${esc(rateDesc)}</dd>
          </div>
        </dl>

        <div class="btn-row termo-nitro-actions">
          <button
            type="button"
            id="btn-termo-medir"
            class="btn btn--primary"
            aria-expanded="${state.activePanel === 'nitro-form' && !state.nitroEsRecarga ? 'true' : 'false'}"
            ${state.isSaving || state.isDeleting ? ' disabled' : ''}
          >
            Medir con regla
          </button>
          <button
            type="button"
            id="btn-termo-recarga"
            class="btn btn--earth"
            aria-expanded="${state.activePanel === 'nitro-form' && state.nitroEsRecarga ? 'true' : 'false'}"
            ${state.isSaving || state.isDeleting ? ' disabled' : ''}
          >
            Registrar recarga
          </button>
        </div>

        ${state.activePanel === 'nitro-form' ? renderNitrogenoFormHTML() : ''}
        ${state.activePanel === 'config-form' ? renderConfigFormHTML() : ''}

        <div class="termo-collapsible">
          <button
            type="button"
            id="btn-toggle-nitro-history"
            class="btn-desplegable termo-collapsible__btn"
            aria-expanded="${state.nitroHistoryOpen ? 'true' : 'false'}"
          >
            <span>Historial de nitrógeno (${analysis.entries.length})</span>
            <span class="btn-desplegable__flecha" aria-hidden="true">▼</span>
          </button>
          ${state.nitroHistoryOpen ? `<div class="termo-collapsible__body">${renderNitrogenoHistoryHTML(analysis)}</div>` : ''}
        </div>
      </article>
    `;
  }

  /* ========================================================================
     Renderizado — Resumen e Inversión y Llenadas de Nitrógeno (COP / Litros)
     ======================================================================== */

  function renderSummaryCardHTML(summary) {
    const pillsHTML = PERIOD_OPTIONS.map((opt) => {
      const active = summary.periodo === opt.id;
      return `
        <button
          type="button"
          class="termo-period-pill${active ? ' is-active' : ''}"
          data-summary-period="${esc(opt.id)}"
          aria-pressed="${active ? 'true' : 'false'}"
        >
          ${esc(opt.label)}
        </button>
      `;
    }).join('');

    const nitro = summary.nitrogeno;
    const nitroValue = nitro.llenadasCount > 0 ? formatCOPTotal(nitro.totalCostoCOP) : '$0';
    const nitroSub = `${nitro.llenadasCount} ${nitro.llenadasCount === 1 ? 'llenada' : 'llenadas'} · ${nitro.totalLitros > 0 ? formatLitros(nitro.totalLitros) : '0 L'}`;
    const nitroAvg = nitro.precioPromedioLitroCOP !== null
      ? `Prom.: ${formatCOP(nitro.precioPromedioLitroCOP)}/L`
      : 'Prom.: Sin datos';

    const comp = summary.pajillasCompradas;
    let compValue = '$0';
    if (comp.entradasCount > 0 && comp.pajillasConPrecio === 0) {
      compValue = 'Sin precio';
    } else if (comp.entradasCount > 0) {
      compValue = formatCOPTotal(comp.inversionTotalCOP);
    }
    const compSub = `${comp.totalPajillas} ${comp.totalPajillas === 1 ? 'pajilla' : 'pajillas'} · ${comp.entradasCount} ${comp.entradasCount === 1 ? 'entrada' : 'entradas'}`;
    const compNote = comp.entradasSinPrecioCount > 0
      ? `${comp.pajillasConPrecio} de ${comp.totalPajillas} pajillas con precio (${comp.entradasSinPrecioCount} sin precio)`
      : '';

    const inv = summary.inventarioActual;
    let invValue = 'Sin existencias';
    if (inv.totalPajillasDisponibles > 0 && inv.pajillasValorizadas === 0) {
      invValue = 'Sin precio';
    } else if (inv.totalPajillasDisponibles > 0) {
      invValue = formatCOPTotal(inv.valorEstimadoCOP);
    }
    const invSub = `${inv.totalPajillasDisponibles} ${inv.totalPajillasDisponibles === 1 ? 'pajilla' : 'pajillas'} disponibles`;
    const invNote = inv.pajillasSinPrecio > 0
      ? `${inv.pajillasValorizadas} de ${inv.totalPajillasDisponibles} pajillas valorizadas`
      : (inv.totalPajillasDisponibles > 0 ? 'Valor según costo promedio por lote' : '');

    return `
      <article class="field-card termo-summary-card" aria-label="Resumen e inversión del termo">
        <div class="termo-summary-head">
          <div>
            <h2 class="field-card__title">Resumen e inversión</h2>
            <p class="field-card__subtitle">Compras del periodo y valor estimado actual en termo.</p>
          </div>
          <div class="termo-period-bar" role="group" aria-label="Filtrar resumen por periodo">
            ${pillsHTML}
          </div>
        </div>

        <div class="termo-summary-grid">
          <div class="termo-summary-tile">
            <span class="termo-summary-tile__kicker">Nitrógeno (${esc(summary.periodoLabel)})</span>
            <strong class="termo-summary-tile__value">${esc(nitroValue)}</strong>
            <span class="termo-summary-tile__sub">${esc(nitroSub)}</span>
            <span class="termo-summary-tile__note">${esc(nitroAvg)}</span>
          </div>

          <div class="termo-summary-tile">
            <span class="termo-summary-tile__kicker">Pajillas compradas (${esc(summary.periodoLabel)})</span>
            <strong class="termo-summary-tile__value">${esc(compValue)}</strong>
            <span class="termo-summary-tile__sub">${esc(compSub)}</span>
            ${compNote ? `<span class="termo-summary-tile__note termo-summary-tile__note--warn">${esc(compNote)}</span>` : ''}
          </div>

          <div class="termo-summary-tile termo-summary-tile--accent">
            <span class="termo-summary-tile__kicker">Inventario actual en termo</span>
            <strong class="termo-summary-tile__value">${esc(invValue)}</strong>
            <span class="termo-summary-tile__sub">${esc(invSub)}</span>
            ${invNote ? `<span class="termo-summary-tile__note">${esc(invNote)}</span>` : ''}
          </div>
        </div>
      </article>
    `;
  }

  function buildRecargaPreview(draft) {
    const rawLitros = String((draft && draft.litros) || '').trim();
    const rawPrecio = String((draft && draft.precio_litro_cop) || '').trim();
    if (!rawLitros && !rawPrecio) {
      return { text: 'Total estimado: ingrese litros y precio por litro.', isError: false, isOk: false };
    }
    const litrosCheck = rawLitros ? validateLitrosInput(rawLitros) : { valid: false, value: null, error: '' };
    const precioCheck = rawPrecio ? validateCOPInput(rawPrecio, { required: true, label: 'El precio por litro' }) : { valid: false, value: null, error: '' };
    if (rawLitros && !litrosCheck.valid) {
      return { text: litrosCheck.error, isError: true, isOk: false };
    }
    if (rawPrecio && !precioCheck.valid) {
      return { text: precioCheck.error, isError: true, isOk: false };
    }
    if (litrosCheck.valid && precioCheck.valid) {
      const total = Math.round(litrosCheck.value * precioCheck.value);
      return {
        text: `Total calculado: ${formatLitros(litrosCheck.value)} × ${formatCOP(precioCheck.value)}/L = ${formatCOPTotal(total)} COP`,
        isError: false,
        isOk: true
      };
    }
    return { text: 'Total estimado: complete litros y precio por litro.', isError: false, isOk: false };
  }

  function renderRecargasFormHTML() {
    const draft = state.formDraft || createRecargaDraft(null);
    const isEditing = Boolean(state.editingRecargaId);
    const todayISO = getTodayLocalISO();
    const preview = buildRecargaPreview(draft);
    const previewCls = preview.isError
      ? 'termo-cost-preview termo-cost-preview--error'
      : (preview.isOk ? 'termo-cost-preview termo-cost-preview--ok' : 'termo-cost-preview');

    return `
      <form id="form-termo-recarga" class="inline-panel termo-form-panel" data-panel-instance="${state.panelInstanceId}" novalidate>
        <h3 class="inline-panel__title">${isEditing ? 'Editar llenada de nitrógeno' : 'Registrar llenada de nitrógeno'}</h3>
        <p class="form-hint">Registro independiente de compras en litros y COP; no altera las mediciones con regla en cm.</p>

        ${state.formError
          ? `<div class="status-banner status-banner--error" role="alert" style="margin-top:4px;">${esc(state.formError)}</div>`
          : ''}

        <div class="form-grid form-grid--two">
          <div class="form-field">
            <label class="form-label" for="termo-recarga-fecha">Fecha *</label>
            <input
              type="date"
              id="termo-recarga-fecha"
              class="form-input"
              max="${esc(todayISO)}"
              value="${esc(draft.fecha)}"
              required
            >
          </div>
          <div class="form-field">
            <label class="form-label" for="termo-recarga-litros">Litros *</label>
            <input
              type="text"
              id="termo-recarga-litros"
              class="form-input"
              inputmode="decimal"
              autocomplete="off"
              placeholder="Ej. 15,5"
              value="${esc(draft.litros)}"
              required
            >
          </div>
          <div class="form-field">
            <label class="form-label" for="termo-recarga-precio">Precio por litro (COP) *</label>
            <input
              type="text"
              id="termo-recarga-precio"
              class="form-input"
              inputmode="numeric"
              autocomplete="off"
              placeholder="Ej. 18.500"
              value="${esc(draft.precio_litro_cop)}"
              required
            >
          </div>
          <div class="form-field">
            <label class="form-label" for="termo-recarga-proveedor">Proveedor (opcional)</label>
            <input
              type="text"
              id="termo-recarga-proveedor"
              class="form-input"
              maxlength="80"
              placeholder="Ej. Cryogas / Distribuidor"
              value="${esc(draft.proveedor)}"
            >
          </div>
        </div>

        <p id="termo-recarga-total-preview" class="${previewCls}" role="status">
          ${esc(preview.text)}
        </p>

        <div class="form-field" style="margin-top:8px;">
          <label class="form-label" for="termo-recarga-notas">Notas (opcional)</label>
          <textarea
            id="termo-recarga-notas"
            class="form-input form-textarea termo-textarea--compact"
            maxlength="240"
            placeholder="Factura, recibo o novedades del llenado"
          >${esc(draft.notas)}</textarea>
        </div>

        <div class="btn-row">
          <button type="submit" id="btn-save-termo-recarga" class="btn btn--earth"${state.isSaving ? ' disabled' : ''}>
            ${isEditing ? 'Guardar cambios' : 'Guardar llenada'}
          </button>
          <button type="button" class="btn btn--secondary" data-action="termo-cancel-panel"${state.isSaving ? ' disabled' : ''}>Cancelar</button>
        </div>
      </form>
    `;
  }

  function renderRecargasCardHTML() {
    const allRecargas = sortRecargasNitrogeno(state.recargasNitrogeno);
    const visibleRecargas = state.recargasShowAll
      ? allRecargas
      : allRecargas.slice(0, RECARGAS_PREVIEW_LIMIT);
    const hasMore = allRecargas.length > RECARGAS_PREVIEW_LIMIT;
    const isNewOpen = state.activePanel === 'recarga-form' && !state.editingRecargaId;

    let listHTML = '';
    if (allRecargas.length === 0) {
      listHTML = '<p class="form-hint termo-history-empty">Aún no hay llenadas de nitrógeno registradas por litro y costo.</p>';
    } else {
      const rows = visibleRecargas.map((r) => {
        const litrosCheck = validateLitrosInput(r.litros);
        const litrosText = litrosCheck.valid ? formatLitros(litrosCheck.value) : '—';
        const precioText = formatCOPOrEmpty(r.precio_litro_cop, 'Sin precio');
        const totalCOP = computeRecargaTotalCOP(r);
        const totalText = totalCOP !== null ? formatCOP(totalCOP) : 'Sin precio';
        const metaParts = [`${precioText}/L`];
        if (r.proveedor) metaParts.push(`Prov.: ${r.proveedor}`);
        return `
          <li class="termo-history-item">
            <div class="termo-history-item__main">
              <div class="termo-history-item__top">
                <strong class="termo-history-item__val">${esc(litrosText)}</strong>
                <span class="termo-tag termo-tag--earth">${esc(totalText)}</span>
                <span class="termo-history-item__date">${esc(formatDateDisplay(r.fecha))}</span>
              </div>
              <div class="termo-history-item__meta">${esc(metaParts.join(' · '))}</div>
              ${r.notas ? `<div class="termo-history-item__note">${esc(r.notas)}</div>` : ''}
            </div>
            <div class="termo-history-item__actions no-print">
              <button
                type="button"
                class="btn btn--secondary btn--sm termo-history-item__del"
                data-edit-recarga="${esc(r.id)}"
                aria-label="Editar llenada del ${esc(r.fecha)}"
                ${state.isSaving || state.isDeleting ? ' disabled' : ''}
              >
                Editar
              </button>
              <button
                type="button"
                class="btn btn--danger-outline btn--sm termo-history-item__del"
                data-delete-recarga="${esc(r.id)}"
                aria-label="Eliminar llenada del ${esc(r.fecha)}"
                ${state.isSaving || state.isDeleting ? ' disabled' : ''}
              >
                Eliminar
              </button>
            </div>
          </li>
        `;
      }).join('');
      listHTML = `<ul class="termo-history-list">${rows}</ul>`;
    }

    return `
      <article class="field-card termo-recargas-card">
        <div class="termo-section-head">
          <div>
            <h2 class="field-card__title">Llenadas de nitrógeno</h2>
            <p class="field-card__subtitle">Control de litros comprados, precio por litro y gasto en COP.</p>
          </div>
          <button
            type="button"
            id="btn-termo-nueva-recarga"
            class="btn btn--earth btn--sm no-print"
            aria-expanded="${isNewOpen ? 'true' : 'false'}"
            ${state.isSaving || state.isDeleting ? ' disabled' : ''}
          >
            + Registrar llenada de nitrógeno
          </button>
        </div>

        ${state.recargaNotice
          ? `<div class="status-banner status-banner--ok termo-notice" role="status">${esc(state.recargaNotice)}</div>`
          : ''}

        ${state.activePanel === 'recarga-form' ? renderRecargasFormHTML() : ''}

        <div class="termo-collapsible__body">
          ${listHTML}
          ${hasMore ? `
            <div class="btn-row no-print" style="margin-top:8px;">
              <button type="button" class="btn btn--secondary btn--sm" data-toggle-recargas-all="1">
                ${state.recargasShowAll ? 'Mostrar menos' : `Ver todas (${allRecargas.length})`}
              </button>
            </div>
          ` : ''}
        </div>
      </article>
    `;
  }

  function buildCompraSubtotalPreview(qtyRaw, precioRaw, emptyLabel, options) {
    const allowZero = Boolean(options && options.allowZero);
    const qtyClean = String(qtyRaw === null || typeof qtyRaw === 'undefined' ? '' : qtyRaw).trim();
    const precioClean = String(precioRaw === null || typeof precioRaw === 'undefined' ? '' : precioRaw).trim();

    let qty = null;
    if (qtyClean !== '') {
      qty = allowZero ? parseStrictNonNegativeInt(qtyClean) : parseStrictPositiveInt(qtyClean);
      if (qty === null) {
        return {
          text: allowZero
            ? 'La cantidad debe ser un entero mayor o igual a 0.'
            : 'La cantidad debe ser un entero positivo mayor que 0.',
          isError: true,
          isOk: false
        };
      }
    }

    if (!precioClean) {
      return { text: emptyLabel || 'Precio: Sin precio (opcional).', isError: false, isOk: false };
    }
    const priceCheck = validateCOPInput(precioClean, { required: false, label: 'El precio por pajilla' });
    if (!priceCheck.valid) {
      return { text: priceCheck.error, isError: true, isOk: false };
    }
    if (qty === null) {
      return {
        text: `Precio unitario: ${formatCOP(priceCheck.value)} COP.`,
        isError: false,
        isOk: false
      };
    }
    if (allowZero && qty === 0) {
      return {
        text: `Precio de referencia: ${formatCOP(priceCheck.value)} COP (sin entrada inicial).`,
        isError: false,
        isOk: false
      };
    }
    const total = Math.round(qty * priceCheck.value);
    return {
      text: `Subtotal compra: ${qty} × ${formatCOP(priceCheck.value)} = ${formatCOPTotal(total)} COP`,
      isError: false,
      isOk: true
    };
  }

  function renderEditEntradaFormHTML() {
    const mov = state.editingMovId
      ? state.movimientos.find((m) => m.id === state.editingMovId && m.subtipo === 'entrada') || null
      : null;
    if (!mov) return '';
    const lote = state.allLotesById.get(mov.lote_id) || null;
    const draft = state.formDraft || createEditEntradaDraft(mov);
    const qty = Math.trunc(Number(mov.cantidad) || 0);
    const todayISO = getTodayLocalISO();
    const preview = buildCompraSubtotalPreview(qty, draft.precio_unitario_cop, 'Sin precio (dejar vacío si no aplica).');
    const previewCls = preview.isError
      ? 'termo-cost-preview termo-cost-preview--error'
      : (preview.isOk ? 'termo-cost-preview termo-cost-preview--ok' : 'termo-cost-preview');

    return `
      <form id="form-termo-edit-entrada" class="inline-panel termo-form-panel" data-panel-instance="${state.panelInstanceId}" data-mov-id="${esc(mov.id)}" novalidate>
        <h4 class="inline-panel__title">Editar entrada — ${esc(lote ? lote.toro_nombre : 'Lote')} (+${qty} ${qty === 1 ? 'pajilla' : 'pajillas'})</h4>

        ${state.formError
          ? `<div class="status-banner status-banner--error" role="alert" style="margin-top:0;">${esc(state.formError)}</div>`
          : ''}

        <div class="form-grid form-grid--two">
          <div class="form-field">
            <label class="form-label" for="termo-edit-entrada-fecha">Fecha *</label>
            <input
              type="date"
              id="termo-edit-entrada-fecha"
              class="form-input"
              max="${esc(todayISO)}"
              value="${esc(draft.fecha)}"
              required
            >
          </div>
          <div class="form-field">
            <label class="form-label" for="termo-edit-entrada-precio">Precio por pajilla (COP, opcional)</label>
            <input
              type="text"
              id="termo-edit-entrada-precio"
              class="form-input"
              inputmode="numeric"
              autocomplete="off"
              placeholder="Ej. 85.000"
              value="${esc(draft.precio_unitario_cop)}"
            >
          </div>
          <div class="form-field">
            <label class="form-label" for="termo-edit-entrada-proveedor">Proveedor (opcional)</label>
            <input
              type="text"
              id="termo-edit-entrada-proveedor"
              class="form-input"
              maxlength="80"
              placeholder="Ej. Genética Ganadera"
              value="${esc(draft.proveedor)}"
            >
          </div>
          <div class="form-field">
            <label class="form-label" for="termo-edit-entrada-motivo">Notas (opcional)</label>
            <input
              type="text"
              id="termo-edit-entrada-motivo"
              class="form-input"
              maxlength="160"
              placeholder="Factura, compra o detalle"
              value="${esc(draft.motivo)}"
            >
          </div>
        </div>

        <p id="termo-edit-entrada-preview" class="${previewCls}" role="status">
          ${esc(preview.text)}
        </p>

        <div class="btn-row">
          <button type="submit" id="btn-save-termo-edit-entrada" class="btn btn--primary"${state.isSaving ? ' disabled' : ''}>
            Guardar cambios
          </button>
          <button type="button" class="btn btn--secondary" data-action="termo-cancel-panel"${state.isSaving ? ' disabled' : ''}>Cancelar</button>
        </div>
      </form>
    `;
  }

  function renderStrawPurchasesCardHTML() {
    const entries = getStrawPurchaseHistory(state.allLotesById, state.movimientos);
    const visible = state.comprasShowAll ? entries : entries.slice(0, COMPRAS_PREVIEW_LIMIT);
    const hasMore = entries.length > COMPRAS_PREVIEW_LIMIT;

    let bodyHTML = '';
    if (entries.length === 0) {
      bodyHTML = '<p class="form-hint termo-history-empty">Aún no hay compras o entradas de pajillas registradas.</p>';
    } else {
      const rows = visible.map((entry) => {
        const unitLabel = entry.precio_unitario_cop !== null
          ? `${formatCOP(entry.precio_unitario_cop)}/u`
          : 'Sin precio';
        const totalLabel = entry.total_cop !== null
          ? `Total: ${formatCOP(entry.total_cop)}`
          : 'Sin precio';
        const metaParts = [];
        if (entry.canastilla !== null) metaParts.push(`Canastilla ${entry.canastilla}`);
        if (entry.toro_codigo) metaParts.push(entry.toro_codigo);
        metaParts.push(unitLabel);
        if (entry.proveedor) metaParts.push(`Prov.: ${entry.proveedor}`);
        const deletedSuffix = entry.loteDeleted ? ' (eliminado)' : '';

        return `
          <li class="termo-history-item">
            <div class="termo-history-item__main">
              <div class="termo-history-item__top">
                <strong class="termo-mov-qty termo-mov-qty--pos">+${entry.cantidad}</strong>
                <span class="termo-history-item__val">${esc(entry.toro_nombre + deletedSuffix)}</span>
                <span class="termo-tag${entry.total_cop !== null ? ' termo-tag--ok' : ''}">${esc(totalLabel)}</span>
                <span class="termo-history-item__date">${esc(formatDateDisplay(entry.fecha))}</span>
              </div>
              <div class="termo-history-item__meta">${esc(metaParts.join(' · '))}</div>
              ${entry.motivo ? `<div class="termo-history-item__note">${esc(entry.motivo)}</div>` : ''}
            </div>
            <div class="termo-history-item__actions no-print">
              <button
                type="button"
                class="btn btn--secondary btn--sm termo-history-item__del"
                data-edit-entrada="${esc(entry.id)}"
                data-edit-context="compras"
                ${state.isSaving || state.isDeleting ? ' disabled' : ''}
              >
                Editar
              </button>
            </div>
          </li>
        `;
      }).join('');
      bodyHTML = `<ul class="termo-history-list">${rows}</ul>`;
    }

    return `
      <article class="field-card termo-compras-card">
        <div class="termo-section-head">
          <div>
            <h3 class="field-card__title">Historial de compras y entradas (${entries.length})</h3>
            <p class="field-card__subtitle">Entradas de pajillas con precio unitario, total y proveedor.</p>
          </div>
        </div>

        ${state.activePanel === 'edit-entrada-form' && state.editEntradaContext === 'compras'
          ? renderEditEntradaFormHTML()
          : ''}

        <div class="termo-collapsible__body">
          ${bodyHTML}
          ${hasMore ? `
            <div class="btn-row no-print" style="margin-top:8px;">
              <button type="button" class="btn btn--secondary btn--sm" data-toggle-compras-all="1">
                ${state.comprasShowAll ? 'Mostrar menos' : `Ver todas (${entries.length})`}
              </button>
            </div>
          ` : ''}
        </div>
      </article>
    `;
  }

  /* ========================================================================
     Renderizado — Sección Pajillas
     ======================================================================== */

  function renderLoteFormHTML() {
    const draft = state.formDraft || createLoteDraft(null);
    const isEditing = Boolean(state.editingLoteId);
    const existingLote = isEditing
      ? (state.lotes.find((l) => l.id === state.editingLoteId) || null)
      : null;
    const existingInit = getLoteInitialQuantity(existingLote);
    const isLegacyBaseEditable = isEditing && existingLote !== null && existingInit > 0;
    const currentStock = existingLote ? calculateLoteStock(existingLote, state.movimientos) : 0;
    const todayISO = getTodayLocalISO();
    const tipoOptions = TIPOS_SEMEN.map((t) => (
      `<option value="${esc(t)}"${draft.tipo_semen === t ? ' selected' : ''}>${esc(t)}</option>`
    )).join('');
    const canastillaOptions = CANASTILLAS.map((n) => (
      `<option value="${n}"${String(draft.canastilla) === String(n) ? ' selected' : ''}>Canastilla ${n}</option>`
    )).join('');
    const razaSuggestions = BREED_SUGGESTIONS.map((r) => `<option value="${esc(r)}"></option>`).join('');
    const compraPreview = !isEditing
      ? buildCompraSubtotalPreview(
        draft.cantidad_inicial,
        draft.precio_unitario_cop,
        'Sin precio (dejar vacío si no aplica).',
        { allowZero: true }
      )
      : null;
    const compraPreviewCls = compraPreview
      ? (compraPreview.isError
        ? 'termo-cost-preview termo-cost-preview--error'
        : (compraPreview.isOk ? 'termo-cost-preview termo-cost-preview--ok' : 'termo-cost-preview'))
      : '';
    const stockUnit = Math.abs(currentStock) === 1 ? 'pajilla' : 'pajillas';

    return `
      <form id="form-termo-lote" class="field-card field-card--highlight termo-form-card" data-panel-instance="${state.panelInstanceId}" novalidate>
        <div class="field-card__header">
          <div>
            <h3 class="field-card__title">${isEditing ? 'Editar lote de pajillas' : 'Nuevo lote de pajillas'}</h3>
            <p class="field-card__subtitle">El stock se calcula automáticamente a partir de los movimientos del lote.</p>
          </div>
        </div>

        ${state.formError
          ? `<div class="status-banner status-banner--error" role="alert" style="margin-top:0;margin-bottom:10px;">${esc(state.formError)}</div>`
          : ''}

        <div class="form-grid form-grid--two">
          <div class="form-field">
            <label class="form-label" for="termo-lote-toro">Nombre del toro *</label>
            <input
              type="text"
              id="termo-lote-toro"
              class="form-input"
              maxlength="80"
              placeholder="Ej. Relámpago FIV"
              value="${esc(draft.toro_nombre)}"
              required
            >
          </div>
          <div class="form-field">
            <label class="form-label" for="termo-lote-codigo">Código del toro</label>
            <input
              type="text"
              id="termo-lote-codigo"
              class="form-input"
              maxlength="40"
              placeholder="Ej. BR-4021"
              value="${esc(draft.toro_codigo)}"
            >
          </div>
          <div class="form-field">
            <label class="form-label" for="termo-lote-raza">Raza</label>
            <input
              type="text"
              id="termo-lote-raza"
              class="form-input"
              list="termo-razas-list"
              maxlength="50"
              placeholder="Ej. Brahman"
              value="${esc(draft.raza)}"
            >
            <datalist id="termo-razas-list">${razaSuggestions}</datalist>
          </div>
          <div class="form-field">
            <label class="form-label" for="termo-lote-tipo-semen">Tipo de semen</label>
            <select id="termo-lote-tipo-semen" class="form-input form-select">${tipoOptions}</select>
          </div>
          <div class="form-field">
            <label class="form-label" for="termo-lote-canastilla">Canastilla (1–6)</label>
            <select id="termo-lote-canastilla" class="form-input form-select">${canastillaOptions}</select>
          </div>
          <div class="form-field">
            <label class="form-label" for="termo-lote-baston">Bastón / Gobleta</label>
            <input
              type="text"
              id="termo-lote-baston"
              class="form-input"
              maxlength="40"
              placeholder="Ej. Bastón A · Gobleta azul"
              value="${esc(draft.baston_gobleta)}"
            >
          </div>
          ${(!isEditing || isLegacyBaseEditable) ? `
            <div class="form-field">
              <label class="form-label" for="termo-lote-cantidad-inicial">Cantidad inicial *</label>
              <input
                type="text"
                id="termo-lote-cantidad-inicial"
                class="form-input"
                inputmode="numeric"
                autocomplete="off"
                value="${esc(draft.cantidad_inicial)}"
                required
              >
              ${isLegacyBaseEditable
                ? '<p class="form-hint" style="margin:4px 0 0;">Stock base heredado de este lote. Las compras nuevas deben registrarse desde + Entrada.</p>'
                : ''}
            </div>
          ` : `
            <div class="form-field">
              <span class="form-label">Stock del lote</span>
              <p class="form-hint" id="termo-lote-stock-info" style="margin:4px 0 0;">
                Stock actual: ${currentStock} ${stockUnit}. El stock de este lote se gestiona mediante movimientos (+ Entrada, Ajuste / Merma o historial).
              </p>
            </div>
          `}
          <div class="form-field">
            <label class="form-label" for="termo-lote-costo">${isEditing ? 'Precio de referencia del lote (COP, respaldo)' : 'Precio por pajilla (COP, opcional)'}</label>
            <input
              type="text"
              id="termo-lote-costo"
              class="form-input"
              inputmode="numeric"
              autocomplete="off"
              placeholder="Ej. 85.000"
              value="${esc(draft.precio_unitario_cop)}"
            >
            ${isEditing
              ? '<p class="form-hint" id="termo-lote-costo-hint" style="margin:4px 0 0;">Precio de referencia del lote (respaldo). Si el lote ya tiene entradas con precio propio, la valorización usa el promedio ponderado de sus entradas (editables desde + Entrada o Historial de compras y entradas).</p>'
              : ''}
          </div>
        </div>

        <div class="form-grid form-grid--two" style="margin-top:12px;">
          ${!isEditing ? `
            <div class="form-field">
              <label class="form-label" for="termo-lote-fecha">Fecha de ingreso</label>
              <input
                type="date"
                id="termo-lote-fecha"
                class="form-input"
                max="${esc(todayISO)}"
                value="${esc(draft.fecha || todayISO)}"
                required
              >
            </div>
          ` : ''}
          <div class="form-field">
            <label class="form-label" for="termo-lote-proveedor">Proveedor (opcional)</label>
            <input
              type="text"
              id="termo-lote-proveedor"
              class="form-input"
              maxlength="80"
              placeholder="Ej. Genética Ganadera"
              value="${esc(draft.proveedor)}"
            >
          </div>
        </div>

        ${!isEditing && compraPreview ? `
          <p id="lote-compra-preview" class="${compraPreviewCls}" role="status">
            ${esc(compraPreview.text)}
          </p>
        ` : ''}

        <div class="form-field" style="margin-top:12px;">
          <label class="form-label" for="termo-lote-notas">Notas (opcional)</label>
          <textarea
            id="termo-lote-notas"
            class="form-input form-textarea termo-textarea--compact"
            maxlength="240"
            placeholder="Color de pajilla, lote de congelación u observaciones"
          >${esc(draft.notas)}</textarea>
        </div>

        <div class="btn-row">
          <button type="submit" id="btn-save-termo-lote" class="btn btn--primary"${state.isSaving ? ' disabled' : ''}>
            ${isEditing ? 'Guardar cambios' : 'Guardar lote'}
          </button>
          <button type="button" class="btn btn--secondary" data-action="termo-cancel-panel"${state.isSaving ? ' disabled' : ''}>Cancelar</button>
          ${isEditing
            ? `<button type="button" class="btn btn--danger-outline" data-delete-lote="${esc(state.editingLoteId)}"${state.isSaving || state.isDeleting ? ' disabled' : ''}>Eliminar lote</button>`
            : ''}
        </div>
      </form>
    `;
  }

  function computeSignedFromMovDraft(draft) {
    const absQty = parseStrictPositiveInt(draft && draft.cantidad);
    if (absQty === null) return null;
    if (draft.operacion === 'entrada') {
      return { subtipo: 'entrada', signed: absQty };
    }
    if (draft.operacion === 'ajuste_pos') {
      return { subtipo: 'ajuste', signed: absQty };
    }
    if (draft.operacion === 'ajuste_neg') {
      return { subtipo: 'ajuste', signed: -absQty };
    }
    return { subtipo: 'merma', signed: -absQty };
  }

  function buildMovPreviewText(currentStock, draft) {
    const raw = String((draft && draft.cantidad) || '').trim();
    const parsed = computeSignedFromMovDraft(draft);
    if (!parsed) {
      if (raw !== '') {
        return { text: 'Ingrese una cantidad entera positiva mayor que 0.', isError: true };
      }
      return { text: `Stock actual: ${currentStock} pajilla(s).`, isError: currentStock < 0 };
    }
    const check = validateLocalMovement(currentStock, parsed.subtipo, parsed.signed);
    if (!check.ok) {
      return { text: check.error, isError: true };
    }
    return {
      text: `Stock resultante: ${currentStock} ${parsed.signed > 0 ? '+' : '−'} ${Math.abs(parsed.signed)} = ${check.resultingStock} pajilla(s).`,
      isError: false
    };
  }

  function renderMovFormHTML(lote, currentStock) {
    const draft = state.formDraft || createMovDraft(lote, 'merma');
    const preview = buildMovPreviewText(currentStock, draft);
    const costPreview = buildCompraSubtotalPreview(draft.cantidad, draft.precio_unitario_cop, 'Sin precio (dejar vacío si no aplica).');
    const costPreviewCls = costPreview.isError
      ? 'termo-cost-preview termo-cost-preview--error'
      : (costPreview.isOk ? 'termo-cost-preview termo-cost-preview--ok' : 'termo-cost-preview');
    const isEntrada = draft.operacion === 'entrada';
    const todayISO = getTodayLocalISO();
    const ops = [
      { value: 'merma', label: 'Merma (-)' },
      { value: 'entrada', label: 'Entrada (+)' },
      { value: 'ajuste_pos', label: 'Ajuste (+)' },
      { value: 'ajuste_neg', label: 'Ajuste (-)' }
    ];

    return `
      <form id="form-termo-movimiento" class="inline-panel termo-form-panel" data-panel-instance="${state.panelInstanceId}" data-lote-id="${esc(lote.id)}" novalidate>
        <h4 class="inline-panel__title">${isEntrada ? 'Registrar entrada' : 'Ajuste / Merma'} — ${esc(lote.toro_nombre || 'Lote')}</h4>

        ${state.formError
          ? `<div class="status-banner status-banner--error" role="alert" style="margin-top:0;">${esc(state.formError)}</div>`
          : ''}

        <div class="termo-op-grid" role="radiogroup" aria-label="Tipo de movimiento">
          ${ops.map((op) => `
            <label class="segmented-btn termo-op-btn${draft.operacion === op.value ? ' is-active' : ''}">
              <input
                type="radio"
                class="sr-only"
                name="termo_mov_operacion"
                value="${op.value}"
                ${draft.operacion === op.value ? 'checked' : ''}
              >
              <span>${esc(op.label)}</span>
            </label>
          `).join('')}
        </div>

        <div class="form-grid form-grid--two">
          <div class="form-field">
            <label class="form-label" for="termo-mov-cantidad">Cantidad de pajillas *</label>
            <input
              type="text"
              id="termo-mov-cantidad"
              class="form-input"
              inputmode="numeric"
              autocomplete="off"
              placeholder="Ej. 1"
              value="${esc(draft.cantidad)}"
              required
            >
          </div>
          <div class="form-field">
            <label class="form-label" for="termo-mov-fecha">Fecha</label>
            <input
              type="date"
              id="termo-mov-fecha"
              class="form-input"
              max="${esc(todayISO)}"
              value="${esc(draft.fecha)}"
              required
            >
          </div>
        </div>

        <div id="termo-mov-entrada-fields" class="form-grid form-grid--two"${isEntrada ? '' : ' hidden'}>
          <div class="form-field">
            <label class="form-label" for="termo-mov-precio">Precio por pajilla (COP, opcional)</label>
            <input
              type="text"
              id="termo-mov-precio"
              class="form-input"
              inputmode="numeric"
              autocomplete="off"
              placeholder="Ej. 85.000"
              value="${esc(draft.precio_unitario_cop || '')}"
            >
          </div>
          <div class="form-field">
            <label class="form-label" for="termo-mov-proveedor">Proveedor (opcional)</label>
            <input
              type="text"
              id="termo-mov-proveedor"
              class="form-input"
              maxlength="80"
              placeholder="Ej. Genética Ganadera"
              value="${esc(draft.proveedor || '')}"
            >
          </div>
        </div>

        <div class="form-field">
          <label class="form-label" for="termo-mov-motivo">Motivo / observación</label>
          <input
            type="text"
            id="termo-mov-motivo"
            class="form-input"
            maxlength="160"
            placeholder="Ej. Descongelación fallida, conteo físico o compra"
            value="${esc(draft.motivo)}"
          >
        </div>

        <p id="mov-stock-preview" class="termo-mov-preview${preview.isError ? ' termo-mov-preview--error' : ''}" role="status">
          ${esc(preview.text)}
        </p>
        <p id="mov-cost-preview" class="${costPreviewCls}" role="status"${isEntrada ? '' : ' hidden'}>
          ${esc(costPreview.text)}
        </p>

        <div class="btn-row">
          <button type="submit" id="btn-save-termo-mov" class="btn btn--primary"${state.isSaving ? ' disabled' : ''}>
            Guardar movimiento
          </button>
          <button type="button" class="btn btn--secondary" data-action="termo-cancel-panel"${state.isSaving ? ' disabled' : ''}>Cancelar</button>
        </div>
      </form>
    `;
  }

  function renderLoteHistoryHTML(lote, movs) {
    const editingInThisLote = state.activePanel === 'edit-entrada-form' &&
      state.editEntradaContext === 'lote' &&
      movs.some((m) => m.id === state.editingMovId);

    const rows = movs.map((m) => {
      const qty = Math.trunc(Number(m.cantidad) || 0);
      const qtyStr = qty > 0 ? `+${qty}` : `${qty}`;
      const qtyCls = qty < 0 ? 'termo-mov-qty--neg' : 'termo-mov-qty--pos';
      const label = SUBTIPO_LABELS[m.subtipo] || String(m.subtipo || 'Movimiento');
      const isEntrada = m.subtipo === 'entrada' && qty > 0;
      const metaParts = [];
      if (isEntrada) {
        const unitPrice = getPositiveCOPValue(m.precio_unitario_cop);
        if (unitPrice !== null) {
          metaParts.push(`${formatCOP(unitPrice)}/u · Total: ${formatCOPTotal(Math.round(qty * unitPrice))}`);
        } else {
          metaParts.push('Sin precio');
        }
        if (m.proveedor) metaParts.push(`Prov.: ${m.proveedor}`);
      }
      return `
        <li class="termo-history-item">
          <div class="termo-history-item__main">
            <div class="termo-history-item__top">
              <strong class="termo-mov-qty ${qtyCls}">${esc(qtyStr)}</strong>
              <span class="termo-tag">${esc(label)}</span>
              <span class="termo-history-item__date">${esc(formatDateDisplay(m.fecha))}</span>
              ${m.reproduccion_id ? '<span class="termo-tag termo-tag--ok">Vinculada a IA</span>' : ''}
            </div>
            ${metaParts.length > 0 ? `<div class="termo-history-item__meta">${esc(metaParts.join(' · '))}</div>` : ''}
            ${m.motivo ? `<div class="termo-history-item__note">${esc(m.motivo)}</div>` : ''}
          </div>
          ${isEntrada ? `
            <div class="termo-history-item__actions no-print">
              <button
                type="button"
                class="btn btn--secondary btn--sm termo-history-item__del"
                data-edit-entrada="${esc(m.id)}"
                data-edit-context="lote"
                ${state.isSaving || state.isDeleting ? ' disabled' : ''}
              >
                Editar
              </button>
            </div>
          ` : ''}
        </li>
      `;
    }).join('');

    const inicial = Number.isFinite(Number(lote.cantidad_inicial)) ? Math.trunc(Number(lote.cantidad_inicial)) : 0;
    const showBaseRow = inicial > 0 || movs.length === 0;
    const loteRefPrice = getLoteRefPriceCOP(lote);
    const baseMeta = inicial > 0
      ? (loteRefPrice !== null ? `Precio ref.: ${formatCOP(loteRefPrice)}/u` : 'Sin precio')
      : '';

    return `
      ${editingInThisLote ? renderEditEntradaFormHTML() : ''}
      <ul class="termo-history-list">
        ${rows}
        ${showBaseRow ? `
          <li class="termo-history-item termo-history-item--base">
            <div class="termo-history-item__main">
              <div class="termo-history-item__top">
                <strong>+${inicial}</strong>
                <span class="termo-tag">Cantidad inicial</span>
              </div>
              ${baseMeta ? `<div class="termo-history-item__meta">${esc(baseMeta)}</div>` : ''}
            </div>
          </li>
        ` : ''}
      </ul>
    `;
  }

  function getFilteredLotes() {
    const q = normalizeSearchText(state.searchQuery);
    const canFilter = String(state.filterCanastilla || 'Todas');
    const pinnedLoteId = getActiveLoteCardPanelLoteId();

    return state.lotes.filter((lote) => {
      if (pinnedLoteId && lote.id === pinnedLoteId) {
        return true;
      }
      if (canFilter !== 'Todas' && String(lote.canastilla) !== canFilter) {
        return false;
      }
      if (!q) return true;
      const hay = normalizeSearchText([
        lote.toro_nombre,
        lote.toro_codigo,
        lote.raza,
        lote.tipo_semen,
        lote.baston_gobleta,
        lote.proveedor
      ].filter(Boolean).join(' '));
      return hay.includes(q);
    });
  }

  function renderLoteCardHTML(lote, cfg) {
    const movs = getMovimientosForLote(lote.id);
    const stock = calculateLoteStock(lote, state.movimientos);
    const status = getLoteStockStatus(stock, cfg.stock_bajo_umbral);
    const isEditingInThisLote = (
      state.activePanel === 'edit-entrada-form' &&
      state.editEntradaContext === 'lote' &&
      getActiveLoteCardPanelLoteId() === lote.id
    );
    const isHistoryOpen = state.expandedLoteHistoryIds.has(lote.id) || isEditingInThisLote;
    const isMovOpen = state.activePanel === 'mov-form' && state.movLoteId === lote.id;
    const isEntradaOpen = isMovOpen && state.formDraft && state.formDraft.operacion === 'entrada';
    const costInfo = computeLoteReferenceCost(lote, state.movimientos);

    let cardCls = 'field-card termo-lote-card';
    if (status.code === 'negativo') cardCls += ' termo-lote-card--danger';
    else if (status.code === 'agotado') cardCls += ' termo-lote-card--empty';
    else if (status.code === 'bajo') cardCls += ' termo-lote-card--warn';

    let badgeHTML = '';
    if (status.code === 'negativo') {
      badgeHTML = '<span class="termo-status-badge termo-status-badge--danger" role="alert">Revisar termo</span>';
    } else if (status.code === 'agotado') {
      badgeHTML = '<span class="termo-status-badge termo-status-badge--muted">Agotado</span>';
    } else if (status.code === 'bajo') {
      badgeHTML = '<span class="termo-status-badge termo-status-badge--warn">Stock bajo</span>';
    }

    const ubicacionParts = [`Canastilla ${lote.canastilla || '—'}`];
    if (lote.baston_gobleta) ubicacionParts.push(lote.baston_gobleta);

    const extraParts = [];
    if (lote.proveedor) extraParts.push(`Prov.: ${lote.proveedor}`);
    if (costInfo.unitPriceExact !== null) {
      const lbl = costInfo.source === 'movimientos' ? 'Precio prom.' : 'Precio ref.';
      extraParts.push(`${lbl}: ${formatCOP(costInfo.unitPriceCOP)}`);
      if (stock > 0) {
        extraParts.push(`Valor: ${formatCOPTotal(Math.round(stock * costInfo.unitPriceExact))}`);
      }
    } else {
      extraParts.push('Sin precio');
    }

    return `
      <article class="${cardCls}" data-lote-card="${esc(lote.id)}">
        <div class="termo-lote-card__top">
          <div class="termo-lote-card__info">
            <div class="termo-lote-card__title-row">
              <h3 class="termo-lote-card__name">${esc(lote.toro_nombre || 'Sin nombre')}</h3>
              ${badgeHTML}
            </div>
            <div class="animal-card__meta">
              ${lote.toro_codigo ? `<span class="meta-pill">${esc(lote.toro_codigo)}</span>` : ''}
              ${lote.raza ? `<span class="meta-pill meta-pill--cat">${esc(lote.raza)}</span>` : ''}
              <span class="meta-pill">${esc(lote.tipo_semen || TIPOS_SEMEN[0])}</span>
              <span class="meta-pill meta-pill--lote">${esc(ubicacionParts.join(' · '))}</span>
            </div>
            ${extraParts.length > 0 ? `<p class="termo-lote-card__extra">${esc(extraParts.join(' · '))}</p>` : ''}
            ${lote.notas ? `<p class="termo-lote-card__note">${esc(lote.notas)}</p>` : ''}
          </div>
          <div class="termo-lote-card__stock${status.code === 'negativo' ? ' is-danger' : (status.code === 'bajo' ? ' is-warn' : '')}" aria-label="Stock actual: ${stock} pajillas">
            <span class="termo-lote-card__stock-num">${stock}</span>
            <span class="termo-lote-card__stock-lbl">${Math.abs(stock) === 1 ? 'pajilla' : 'pajillas'}</span>
          </div>
        </div>

        ${status.code === 'negativo' ? `
          <div class="termo-alert termo-alert--danger termo-lote-alert" role="alert">
            <strong>Revisar termo</strong>
            <div class="termo-alert__body">
              El saldo quedó negativo (${stock}) tras sincronizar movimientos. Verifique físicamente la canastilla y registre un ajuste positivo si corresponde.
            </div>
          </div>
        ` : ''}

        <div class="termo-lote-card__actions no-print">
          <button
            type="button"
            class="btn btn--primary btn--sm"
            data-open-entrada="${esc(lote.id)}"
            aria-expanded="${isEntradaOpen ? 'true' : 'false'}"
            ${state.isSaving || state.isDeleting ? ' disabled' : ''}
          >
            + Entrada
          </button>
          <button
            type="button"
            class="btn btn--secondary btn--sm"
            data-open-mov="${esc(lote.id)}"
            aria-expanded="${isMovOpen && !isEntradaOpen ? 'true' : 'false'}"
            ${state.isSaving || state.isDeleting ? ' disabled' : ''}
          >
            Ajuste / Merma
          </button>
          <button
            type="button"
            class="btn btn--secondary btn--sm"
            data-toggle-lote-history="${esc(lote.id)}"
            aria-expanded="${isHistoryOpen ? 'true' : 'false'}"
          >
            Historial (${movs.length})
          </button>
          <button
            type="button"
            class="btn btn--secondary btn--sm"
            data-edit-lote="${esc(lote.id)}"
            ${state.isSaving || state.isDeleting ? ' disabled' : ''}
          >
            Editar
          </button>
        </div>

        ${isMovOpen ? renderMovFormHTML(lote, stock) : ''}
        ${isHistoryOpen ? `<div class="termo-collapsible__body">${renderLoteHistoryHTML(lote, movs)}</div>` : ''}
      </article>
    `;
  }

  function renderLotesResultsInner() {
    const cfg = state.reproConfig;
    const filtered = getFilteredLotes();
    if (state.lotes.length === 0) {
      return `
        <div class="field-card empty-state">
          <h3 class="empty-state__title">Aún no hay lotes de pajillas</h3>
          <p class="empty-state__desc">Toque <strong>+ Nuevo lote</strong> para registrar toros, canastillas y existencias iniciales del termo.</p>
        </div>
      `;
    }
    if (filtered.length === 0) {
      return `
        <div class="field-card empty-state">
          <h3 class="empty-state__title">Sin coincidencias</h3>
          <p class="empty-state__desc">No hay lotes para el filtro o búsqueda actual.</p>
          <div class="btn-row" style="justify-content:center;">
            <button type="button" class="btn btn--secondary btn--sm" data-action="termo-clear-filters">Limpiar filtros</button>
          </div>
        </div>
      `;
    }
    return `<div class="termo-lotes-list">${filtered.map((l) => renderLoteCardHTML(l, cfg)).join('')}</div>`;
  }

  function getLotesTotalsSummary() {
    let totalPajillas = 0;
    let negativeCount = 0;
    let lowCount = 0;
    state.lotes.forEach((lote) => {
      const stock = calculateLoteStock(lote, state.movimientos);
      totalPajillas += stock;
      if (stock < 0) negativeCount += 1;
      else if (stock > 0 && stock <= state.reproConfig.stock_bajo_umbral) lowCount += 1;
    });
    return { totalLotes: state.lotes.length, totalPajillas, negativeCount, lowCount };
  }

  function renderPajillasSectionHTML() {
    const summary = getLotesTotalsSummary();
    const canastillaChoices = ['Todas'].concat(CANASTILLAS.map((n) => String(n)));
    const pillsHTML = canastillaChoices.map((choice) => {
      const active = String(state.filterCanastilla) === choice;
      const label = choice === 'Todas' ? 'Todas' : `C${choice}`;
      const aria = choice === 'Todas' ? 'Todas las canastillas' : `Filtrar canastilla ${choice}`;
      return `
        <button
          type="button"
          class="termo-canastilla-pill${active ? ' is-active' : ''}"
          data-filter-canastilla="${esc(choice)}"
          aria-pressed="${active ? 'true' : 'false'}"
          aria-label="${esc(aria)}"
        >
          ${esc(label)}
        </button>
      `;
    }).join('');

    const loteUnit = summary.totalLotes === 1 ? 'lote' : 'lotes';
    const pajUnit = Math.abs(summary.totalPajillas) === 1 ? 'pajilla' : 'pajillas';

    return `
      <section class="termo-pajillas-section" aria-label="Inventario de pajillas">
        <div class="hato-header-row--compact">
          <div class="hato-header-row__title-wrap">
            <h2 class="view-header__title">Pajillas en termo</h2>
            <p class="form-hint" id="termo-lotes-summary">${summary.totalLotes} ${loteUnit} · ${summary.totalPajillas} ${pajUnit}</p>
          </div>
          <button
            type="button"
            id="btn-termo-nuevo-lote"
            class="btn btn--primary btn--sm no-print"
            aria-expanded="${state.activePanel === 'lote-form' && !state.editingLoteId ? 'true' : 'false'}"
            ${state.isSaving || state.isDeleting ? ' disabled' : ''}
          >
            + Nuevo lote
          </button>
        </div>

        ${state.termoNotice
          ? `<div class="status-banner status-banner--ok termo-notice" role="status">${esc(state.termoNotice)}</div>`
          : ''}

        ${summary.negativeCount > 0 ? `
          <div class="termo-alert termo-alert--danger termo-alert-gap" role="alert">
            <strong>Revisar termo</strong>
            <div class="termo-alert__body">
              Hay ${summary.negativeCount} lote(s) con stock negativo tras fusión. No se alteran automáticamente; revise el termo físico y registre un ajuste si corresponde.
            </div>
          </div>
        ` : ''}

        ${state.activePanel === 'lote-form' ? renderLoteFormHTML() : ''}

        <div class="search-box search-box--compact no-print">
          ${buildSearchIconSVG()}
          <input
            type="search"
            id="input-termo-search"
            class="form-input search-box__input"
            placeholder="Buscar toro, código o raza…"
            aria-label="Buscar por toro, código o raza"
            value="${esc(state.searchQuery)}"
          >
          <button
            type="button"
            id="btn-clear-termo-search"
            class="search-box__clear"
            aria-label="Limpiar búsqueda"
            ${state.searchQuery ? '' : 'hidden'}
          >✕</button>
        </div>

        <div class="termo-canastilla-bar no-print" role="group" aria-label="Filtrar por canastilla">
          ${pillsHTML}
        </div>

        <div id="termo-lotes-results">
          ${renderLotesResultsInner()}
        </div>

        ${renderStrawPurchasesCardHTML()}
      </section>
    `;
  }

  /* ========================================================================
     Acciones de Guardado y Eliminación Lógica
     ======================================================================== */

  function setSaveButtonDisabled(buttonId, disabled) {
    if (typeof document === 'undefined' || !buttonId) return;
    const btn = document.getElementById(buttonId);
    if (btn) {
      btn.disabled = Boolean(disabled);
    }
  }

  async function handleSaveLote(_form) {
    if (state.isSaving) return;
    syncDraftFromDOM();
    const d = state.formDraft;
    const toroNombre = String(d.toro_nombre || '').trim();
    if (!toroNombre) {
      state.formError = 'Escriba el nombre del toro.';
      host.rerenderCurrentView(false);
      return;
    }

    const isEditing = Boolean(state.editingLoteId);
    const existing = isEditing
      ? (state.lotes.find((l) => l.id === state.editingLoteId) || null)
      : null;
    if (isEditing && !existing) {
      state.formError = 'No se encontró el lote que intenta editar.';
      host.rerenderCurrentView(false);
      return;
    }

    const isLegacyBaseEditable = isEditing && getLoteInitialQuantity(existing) > 0;
    let cantidadInicial = 0;

    if (!isEditing || isLegacyBaseEditable) {
      const parsedInit = parseStrictNonNegativeInt(d.cantidad_inicial);
      if (parsedInit === null) {
        state.formError = 'La cantidad inicial debe ser un entero mayor o igual a 0.';
        host.rerenderCurrentView(false);
        return;
      }
      cantidadInicial = parsedInit;
    }

    const canastilla = parseInt(d.canastilla, 10);
    if (!CANASTILLAS.includes(canastilla)) {
      state.formError = 'Seleccione una canastilla válida (1 a 6).';
      host.rerenderCurrentView(false);
      return;
    }

    const priceCheck = validateCOPInput(d.precio_unitario_cop, {
      required: false,
      label: 'El precio por pajilla'
    });
    if (!priceCheck.valid) {
      state.formError = priceCheck.error;
      host.rerenderCurrentView(false);
      return;
    }
    const precioUnitarioCOP = priceCheck.value;
    const proveedor = String(d.proveedor || '').trim();

    const todayISO = getTodayLocalISO();
    let fechaIngreso = '';

    if (isLegacyBaseEditable) {
      const movSum = calculateMovimientosSum(state.editingLoteId, state.movimientos);
      if (cantidadInicial + movSum < 0) {
        state.formError = `Con los movimientos registrados (${movSum}), la cantidad inicial mínima es ${Math.abs(movSum)} para no dejar el lote negativo.`;
        host.rerenderCurrentView(false);
        return;
      }
    } else if (!isEditing && cantidadInicial > 0) {
      fechaIngreso = String(d.fecha || todayISO).trim();
      if (!parseLocalDateParts(fechaIngreso)) {
        state.formError = 'Ingrese una fecha de ingreso válida.';
        host.rerenderCurrentView(false);
        return;
      }
      if (fechaIngreso > todayISO) {
        state.formError = 'La fecha de ingreso no puede ser posterior a hoy.';
        host.rerenderCurrentView(false);
        return;
      }
    }

    const record = {
      tipo: TIPO_LOTE,
      toro_nombre: toroNombre,
      toro_codigo: String(d.toro_codigo || '').trim(),
      raza: String(d.raza || '').trim(),
      tipo_semen: TIPOS_SEMEN.includes(d.tipo_semen) ? d.tipo_semen : TIPOS_SEMEN[0],
      canastilla,
      baston_gobleta: String(d.baston_gobleta || '').trim(),
      cantidad_inicial: isLegacyBaseEditable ? cantidadInicial : 0,
      proveedor,
      precio_unitario_cop: precioUnitarioCOP,
      costo_unitario: precioUnitarioCOP,
      notas: String(d.notas || '').trim(),
      deleted: false
    };

    if (isEditing) {
      record.id = state.editingLoteId;
      if (existing && existing.created_at) {
        record.created_at = existing.created_at;
      }
    } else {
      record.id = DB.generateUUIDv4();
    }

    const session = state.viewSession;
    state.formError = '';
    state.isSaving = true;
    setSaveButtonDisabled('btn-save-termo-lote', true);
    try {
      if (!isEditing && cantidadInicial > 0) {
        const initMovRecord = {
          id: DB.generateUUIDv4(),
          tipo: TIPO_MOVIMIENTO,
          lote_id: record.id,
          subtipo: 'entrada',
          cantidad: cantidadInicial,
          fecha: fechaIngreso,
          reproduccion_id: null,
          precio_unitario_cop: precioUnitarioCOP,
          proveedor,
          motivo: 'Entrada inicial',
          deleted: false
        };
        await DB.putMany('termo_semen', [record, initMovRecord]);
      } else {
        await DB.put('termo_semen', record);
      }
      await reloadFromDB();
      await host.refreshStats();
      const noticeText = isEditing ? `Lote "${toroNombre}" actualizado.` : `Lote "${toroNombre}" registrado.`;
      state.isSaving = false;
      if (session === state.viewSession) {
        closeActivePanel({ rerender: false });
        state.termoNotice = noticeText;
        host.rerenderCurrentView(false);
        host.showToast(noticeText);
      }
    } catch (err) {
      host.reportError(err, 'Error guardando lote de pajillas');
      state.isSaving = false;
      if (session === state.viewSession) {
        state.formError = (err && err.message) ? err.message : 'No se pudo guardar el lote de pajillas.';
        host.rerenderCurrentView(false);
      }
    } finally {
      state.isSaving = false;
      setSaveButtonDisabled('btn-save-termo-lote', false);
    }
  }

  async function handleSaveMovimiento(form) {
    if (state.isSaving) return;
    syncDraftFromDOM();
    const loteId = state.movLoteId || form.getAttribute('data-lote-id') || '';
    const lote = state.lotes.find((l) => l.id === loteId);
    if (!lote) {
      state.formError = 'No se encontró el lote seleccionado.';
      host.rerenderCurrentView(false);
      return;
    }

    const parsed = computeSignedFromMovDraft(state.formDraft);
    if (!parsed) {
      state.formError = 'Ingrese una cantidad entera mayor que 0.';
      host.rerenderCurrentView(false);
      return;
    }

    const fecha = String(state.formDraft.fecha || '').trim();
    if (!parseLocalDateParts(fecha)) {
      state.formError = 'Ingrese una fecha válida.';
      host.rerenderCurrentView(false);
      return;
    }
    if (fecha > getTodayLocalISO()) {
      state.formError = 'La fecha del movimiento no puede ser posterior a hoy.';
      host.rerenderCurrentView(false);
      return;
    }

    let precioUnitarioCOP = null;
    let proveedor = '';
    if (parsed.subtipo === 'entrada') {
      const priceCheck = validateCOPInput(state.formDraft.precio_unitario_cop, {
        required: false,
        label: 'El precio por pajilla'
      });
      if (!priceCheck.valid) {
        state.formError = priceCheck.error;
        host.rerenderCurrentView(false);
        return;
      }
      precioUnitarioCOP = priceCheck.value;
      proveedor = String(state.formDraft.proveedor || '').trim();
    }

    const currentStock = calculateLoteStock(lote, state.movimientos);
    const check = validateLocalMovement(currentStock, parsed.subtipo, parsed.signed);
    if (!check.ok) {
      state.formError = check.error;
      host.rerenderCurrentView(false);
      return;
    }

    const record = {
      tipo: TIPO_MOVIMIENTO,
      lote_id: lote.id,
      subtipo: parsed.subtipo,
      cantidad: parsed.signed,
      fecha,
      reproduccion_id: null,
      motivo: String(state.formDraft.motivo || '').trim(),
      deleted: false
    };
    if (parsed.subtipo === 'entrada') {
      record.precio_unitario_cop = precioUnitarioCOP;
      record.proveedor = proveedor;
    }

    const session = state.viewSession;
    state.formError = '';
    state.isSaving = true;
    setSaveButtonDisabled('btn-save-termo-mov', true);
    try {
      await DB.put('termo_semen', record);
      await reloadFromDB();
      await host.refreshStats();
      state.isSaving = false;
      if (session === state.viewSession) {
        state.expandedLoteHistoryIds.add(lote.id);
        closeActivePanel({ rerender: false });
        state.termoNotice = `Movimiento guardado (${parsed.signed > 0 ? '+' : ''}${parsed.signed}) en "${lote.toro_nombre}". Nuevo stock: ${check.resultingStock}.`;
        host.rerenderCurrentView(false);
        host.showToast(`Stock actualizado: ${check.resultingStock} pajilla(s).`);
      }
    } catch (err) {
      host.reportError(err, 'Error guardando movimiento de pajillas');
      state.isSaving = false;
      if (session === state.viewSession) {
        state.formError = (err && err.message) ? err.message : 'No se pudo guardar el movimiento.';
        host.rerenderCurrentView(false);
      }
    } finally {
      state.isSaving = false;
      setSaveButtonDisabled('btn-save-termo-mov', false);
    }
  }

  async function handleSaveEditEntrada() {
    if (state.isSaving) return;
    syncDraftFromDOM();
    const mov = state.editingMovId
      ? state.movimientos.find((m) => m.id === state.editingMovId && m.subtipo === 'entrada') || null
      : null;
    if (!mov) {
      state.formError = 'No se encontró la entrada seleccionada.';
      host.rerenderCurrentView(false);
      return;
    }

    const d = state.formDraft || {};
    const fecha = String(d.fecha || '').trim();
    if (!parseLocalDateParts(fecha)) {
      state.formError = 'Ingrese una fecha válida.';
      host.rerenderCurrentView(false);
      return;
    }
    if (fecha > getTodayLocalISO()) {
      state.formError = 'La fecha de la entrada no puede ser posterior a hoy.';
      host.rerenderCurrentView(false);
      return;
    }

    const priceCheck = validateCOPInput(d.precio_unitario_cop, {
      required: false,
      label: 'El precio por pajilla'
    });
    if (!priceCheck.valid) {
      state.formError = priceCheck.error;
      host.rerenderCurrentView(false);
      return;
    }

    const updatedRecord = {
      id: mov.id,
      tipo: TIPO_MOVIMIENTO,
      lote_id: mov.lote_id,
      subtipo: 'entrada',
      cantidad: Math.trunc(Number(mov.cantidad) || 0),
      fecha,
      reproduccion_id: mov.reproduccion_id || null,
      precio_unitario_cop: priceCheck.value,
      proveedor: String(d.proveedor || '').trim(),
      motivo: String(d.motivo || '').trim(),
      deleted: false
    };
    if (mov.created_at) {
      updatedRecord.created_at = mov.created_at;
    }

    const session = state.viewSession;
    state.formError = '';
    state.isSaving = true;
    setSaveButtonDisabled('btn-save-termo-edit-entrada', true);
    try {
      await DB.put('termo_semen', updatedRecord);
      await reloadFromDB();
      await host.refreshStats();
      state.isSaving = false;
      if (session === state.viewSession) {
        closeActivePanel({ rerender: false });
        state.termoNotice = 'Entrada de pajillas actualizada.';
        host.rerenderCurrentView(false);
        host.showToast('Entrada actualizada.');
      }
    } catch (err) {
      host.reportError(err, 'Error actualizando entrada de pajillas');
      state.isSaving = false;
      if (session === state.viewSession) {
        state.formError = (err && err.message) ? err.message : 'No se pudo actualizar la entrada.';
        host.rerenderCurrentView(false);
      }
    } finally {
      state.isSaving = false;
      setSaveButtonDisabled('btn-save-termo-edit-entrada', false);
    }
  }

  async function handleSaveRecarga() {
    if (state.isSaving) return;
    syncDraftFromDOM();
    const d = state.formDraft || {};

    const fecha = String(d.fecha || '').trim();
    if (!parseLocalDateParts(fecha)) {
      state.formError = 'Seleccione una fecha válida.';
      host.rerenderCurrentView(false);
      return;
    }
    if (fecha > getTodayLocalISO()) {
      state.formError = 'La fecha de la llenada no puede ser posterior a hoy.';
      host.rerenderCurrentView(false);
      return;
    }

    const litrosCheck = validateLitrosInput(d.litros);
    if (!litrosCheck.valid) {
      state.formError = litrosCheck.error;
      host.rerenderCurrentView(false);
      return;
    }

    const precioCheck = validateCOPInput(d.precio_litro_cop, {
      required: true,
      label: 'El precio por litro'
    });
    if (!precioCheck.valid) {
      state.formError = precioCheck.error;
      host.rerenderCurrentView(false);
      return;
    }

    const costoTotalCOP = Math.round(litrosCheck.value * precioCheck.value);
    const isEditing = Boolean(state.editingRecargaId);
    const existing = isEditing
      ? (state.recargasNitrogeno.find((r) => r.id === state.editingRecargaId) || null)
      : null;

    const record = {
      tipo: TIPO_RECARGA_NITROGENO,
      fecha,
      litros: litrosCheck.value,
      precio_litro_cop: precioCheck.value,
      costo_total_cop: costoTotalCOP,
      proveedor: String(d.proveedor || '').trim(),
      notas: String(d.notas || '').trim(),
      deleted: false
    };
    if (isEditing) {
      record.id = state.editingRecargaId;
      if (existing && existing.created_at) {
        record.created_at = existing.created_at;
      }
    }

    const session = state.viewSession;
    state.formError = '';
    state.isSaving = true;
    setSaveButtonDisabled('btn-save-termo-recarga', true);
    try {
      await DB.put('termo_semen', record);
      await reloadFromDB();
      await host.refreshStats();
      const noticeText = isEditing
        ? `Llenada actualizada: ${formatLitros(record.litros)} · ${formatCOPTotal(costoTotalCOP)}.`
        : `Llenada registrada: ${formatLitros(record.litros)} · ${formatCOPTotal(costoTotalCOP)}.`;
      state.isSaving = false;
      if (session === state.viewSession) {
        closeActivePanel({ rerender: false });
        state.recargaNotice = noticeText;
        host.rerenderCurrentView(false);
        host.showToast(noticeText);
      }
    } catch (err) {
      host.reportError(err, 'Error guardando llenada de nitrógeno');
      state.isSaving = false;
      if (session === state.viewSession) {
        state.formError = (err && err.message) ? err.message : 'No se pudo guardar la llenada de nitrógeno.';
        host.rerenderCurrentView(false);
      }
    } finally {
      state.isSaving = false;
      setSaveButtonDisabled('btn-save-termo-recarga', false);
    }
  }

  async function handleSaveNitrogeno() {
    if (state.isSaving) return;
    syncDraftFromDOM();
    const d = state.formDraft;
    const rawNivel = String(d.nivel_cm || '').trim();
    const nivel = Number(rawNivel);
    if (rawNivel === '' || !Number.isFinite(nivel) || nivel < 0) {
      state.formError = 'Ingrese un nivel en cm válido (mayor o igual a 0).';
      host.rerenderCurrentView(false);
      return;
    }
    const fecha = String(d.fecha || '').trim();
    if (!parseLocalDateParts(fecha)) {
      state.formError = 'Seleccione una fecha válida.';
      host.rerenderCurrentView(false);
      return;
    }
    if (fecha > getTodayLocalISO()) {
      state.formError = 'La fecha de medición no puede ser posterior a hoy.';
      host.rerenderCurrentView(false);
      return;
    }

    const esRecarga = Boolean(state.nitroEsRecarga);
    const record = {
      tipo: TIPO_NITROGENO,
      fecha,
      nivel_cm: round1(nivel),
      es_recarga: esRecarga,
      notas: String(d.notas || '').trim(),
      deleted: false
    };

    const session = state.viewSession;
    state.formError = '';
    state.isSaving = true;
    setSaveButtonDisabled('btn-save-termo-nitro', true);
    try {
      await DB.put('termo_semen', record);
      await reloadFromDB();
      await host.refreshStats();
      const noticeText = esRecarga
        ? `Recarga registrada: ${formatDecimal(record.nivel_cm, 1)} cm el ${formatDateDisplay(fecha)}.`
        : `Medición registrada: ${formatDecimal(record.nivel_cm, 1)} cm el ${formatDateDisplay(fecha)}.`;
      state.isSaving = false;
      if (session === state.viewSession) {
        closeActivePanel({ rerender: false });
        state.nitroNotice = noticeText;
        host.rerenderCurrentView(false);
        host.showToast(noticeText);
      }
    } catch (err) {
      host.reportError(err, 'Error guardando medición de nitrógeno');
      state.isSaving = false;
      if (session === state.viewSession) {
        state.formError = (err && err.message) ? err.message : 'No se pudo guardar la medición de nitrógeno.';
        host.rerenderCurrentView(false);
      }
    } finally {
      state.isSaving = false;
      setSaveButtonDisabled('btn-save-termo-nitro', false);
    }
  }

  async function handleSaveConfig() {
    if (state.isSaving) return;
    syncDraftFromDOM();
    const d = state.formDraft;
    const minCm = Number(d.nitrogeno_min_cm);
    const diasMed = parseStrictPositiveInt(d.nitrogeno_dias_medicion);
    const tasa = Number(d.nitrogeno_tasa_default_cm_dia);
    const stockBajo = parseStrictNonNegativeInt(d.stock_bajo_umbral);

    if (String(d.nitrogeno_min_cm).trim() === '' || !Number.isFinite(minCm) || minCm < 0) {
      state.formError = 'El nivel mínimo debe ser un número mayor o igual a 0.';
      host.rerenderCurrentView(false);
      return;
    }
    if (diasMed === null) {
      state.formError = 'Los días entre mediciones deben ser un entero mayor o igual a 1.';
      host.rerenderCurrentView(false);
      return;
    }
    if (String(d.nitrogeno_tasa_default_cm_dia).trim() === '' || !Number.isFinite(tasa) || tasa <= 0) {
      state.formError = 'La tasa por defecto debe ser mayor que 0 cm/día.';
      host.rerenderCurrentView(false);
      return;
    }
    if (stockBajo === null) {
      state.formError = 'El umbral de stock bajo debe ser un entero mayor o igual a 0.';
      host.rerenderCurrentView(false);
      return;
    }

    const session = state.viewSession;
    state.formError = '';
    state.isSaving = true;
    setSaveButtonDisabled('btn-save-termo-config', true);
    try {
      await DB.setReproConfig({
        nitrogeno_min_cm: round1(minCm),
        nitrogeno_dias_medicion: diasMed,
        nitrogeno_tasa_default_cm_dia: round3(tasa),
        stock_bajo_umbral: stockBajo
      });
      await reloadFromDB();
      await host.refreshStats();
      state.isSaving = false;
      if (session === state.viewSession) {
        closeActivePanel({ rerender: false });
        state.nitroNotice = 'Ajustes guardados localmente.';
        host.rerenderCurrentView(false);
        host.showToast('Ajustes de termo guardados.');
      }
    } catch (err) {
      host.reportError(err, 'Error guardando ajustes de termo');
      state.isSaving = false;
      if (session === state.viewSession) {
        state.formError = (err && err.message) ? err.message : 'No se pudieron guardar los ajustes.';
        host.rerenderCurrentView(false);
      }
    } finally {
      state.isSaving = false;
      setSaveButtonDisabled('btn-save-termo-config', false);
    }
  }

  function confirmDeleteLote(loteId) {
    if (state.isDeleting || state.isSaving) return;
    const lote = state.lotes.find((l) => l.id === loteId);
    if (!lote) return;
    const stock = calculateLoteStock(lote, state.movimientos);
    const unidad = Math.abs(stock) === 1 ? 'pajilla' : 'pajillas';
    let stockPrefix = '';
    if (stock > 0) {
      stockPrefix = `Este lote aún tiene ${stock} ${unidad} en stock. `;
    } else if (stock < 0) {
      stockPrefix = `Este lote tiene un saldo negativo de ${stock} ${unidad} pendiente de revisión. `;
    }
    const session = state.viewSession;
    host.openConfirmModal({
      pushHistory: true,
      unwindBeforeLeave: true,
      title: 'Eliminar lote',
      message: `${stockPrefix}¿Desea marcar como eliminado el lote "${lote.toro_nombre}"? El historial se conserva como borrado lógico para sincronización segura.`,
      stayLabel: 'Cancelar',
      leaveLabel: 'Eliminar',
      onLeave: async () => {
        if (state.isDeleting || state.isSaving) return;
        state.isDeleting = true;
        try {
          await DB.softDelete('termo_semen', lote.id);
          await reloadFromDB();
          await host.refreshStats();
          state.isDeleting = false;
          if (session === state.viewSession) {
            closeActivePanel({ rerender: false });
            state.termoNotice = `Lote "${lote.toro_nombre}" eliminado.`;
            host.rerenderCurrentView(false);
            host.showToast('Lote eliminado.');
          }
        } catch (err) {
          host.reportError(err, 'Error eliminando lote');
          state.isDeleting = false;
          if (session === state.viewSession) {
            host.rerenderCurrentView(false);
          }
        } finally {
          state.isDeleting = false;
        }
      }
    });
  }

  function confirmDeleteNitro(nitroId) {
    if (state.isDeleting || state.isSaving) return;
    const rec = state.nitrogeno.find((r) => r.id === nitroId);
    if (!rec) return;
    const session = state.viewSession;
    host.openConfirmModal({
      pushHistory: true,
      unwindBeforeLeave: true,
      title: 'Eliminar medición',
      message: `¿Desea eliminar el registro del ${formatDateDisplay(rec.fecha)} (${formatDecimal(rec.nivel_cm, 1)} cm)?`,
      stayLabel: 'Cancelar',
      leaveLabel: 'Eliminar',
      onLeave: async () => {
        if (state.isDeleting || state.isSaving) return;
        state.isDeleting = true;
        try {
          await DB.softDelete('termo_semen', rec.id);
          await reloadFromDB();
          await host.refreshStats();
          state.isDeleting = false;
          if (session === state.viewSession) {
            state.nitroNotice = 'Registro de nitrógeno eliminado.';
            host.rerenderCurrentView(false);
            host.showToast('Registro eliminado.');
          }
        } catch (err) {
          host.reportError(err, 'Error eliminando medición de nitrógeno');
          state.isDeleting = false;
          if (session === state.viewSession) {
            host.rerenderCurrentView(false);
          }
        } finally {
          state.isDeleting = false;
        }
      }
    });
  }

  function confirmDeleteRecarga(recargaId) {
    if (state.isDeleting || state.isSaving) return;
    const rec = state.recargasNitrogeno.find((r) => r.id === recargaId);
    if (!rec) return;
    const litrosText = formatLitros(rec.litros);
    const totalCOP = computeRecargaTotalCOP(rec);
    const totalText = totalCOP !== null ? ` · ${formatCOP(totalCOP)}` : '';
    const session = state.viewSession;
    host.openConfirmModal({
      pushHistory: true,
      unwindBeforeLeave: true,
      title: 'Eliminar llenada',
      message: `¿Desea eliminar la llenada del ${formatDateDisplay(rec.fecha)} (${litrosText}${totalText})?`,
      stayLabel: 'Cancelar',
      leaveLabel: 'Eliminar',
      onLeave: async () => {
        if (state.isDeleting || state.isSaving) return;
        state.isDeleting = true;
        try {
          await DB.softDelete('termo_semen', rec.id);
          await reloadFromDB();
          await host.refreshStats();
          state.isDeleting = false;
          if (session === state.viewSession) {
            if (state.activePanel === 'recarga-form' && state.editingRecargaId === rec.id) {
              closeActivePanel({ rerender: false });
            }
            state.recargaNotice = 'Llenada de nitrógeno eliminada.';
            host.rerenderCurrentView(false);
            host.showToast('Llenada eliminada.');
          }
        } catch (err) {
          host.reportError(err, 'Error eliminando llenada de nitrógeno');
          state.isDeleting = false;
          if (session === state.viewSession) {
            host.rerenderCurrentView(false);
          }
        } finally {
          state.isDeleting = false;
        }
      }
    });
  }

  /* ========================================================================
     Renderizado Principal y Enlace de Eventos
     ======================================================================== */

  function updateLotesResultsInPlace() {
    if (state.activePanel === 'mov-form' || (state.activePanel === 'edit-entrada-form' && state.editEntradaContext === 'lote')) {
      syncDraftFromDOM(boundContainerEl);
    }
    const wrap = document.getElementById('termo-lotes-results');
    if (wrap) {
      wrap.innerHTML = renderLotesResultsInner();
    }
    const bar = document.querySelector('.termo-canastilla-bar');
    if (bar) {
      bar.querySelectorAll('[data-filter-canastilla]').forEach((btn) => {
        const active = btn.getAttribute('data-filter-canastilla') === String(state.filterCanastilla);
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    }
  }

  function updateMovPreviewInPlace() {
    syncDraftFromDOM();
    const form = getActiveFormElement();
    const previewEl = document.getElementById('mov-stock-preview');
    if (!form || !previewEl) return;
    const loteId = state.movLoteId || form.getAttribute('data-lote-id') || '';
    const lote = state.lotes.find((l) => l.id === loteId);
    if (!lote) return;
    const currentStock = calculateLoteStock(lote, state.movimientos);
    const preview = buildMovPreviewText(currentStock, state.formDraft);
    previewEl.textContent = preview.text;
    previewEl.classList.toggle('termo-mov-preview--error', preview.isError);
    form.querySelectorAll('.termo-op-btn').forEach((lbl) => {
      const inp = lbl.querySelector('input[type="radio"]');
      lbl.classList.toggle('is-active', Boolean(inp && inp.checked));
    });

    const isEntrada = state.formDraft.operacion === 'entrada';
    const titleEl = form.querySelector('.inline-panel__title');
    if (titleEl) {
      titleEl.textContent = `${isEntrada ? 'Registrar entrada' : 'Ajuste / Merma'} — ${lote.toro_nombre || 'Lote'}`;
    }
    const entradaFields = document.getElementById('termo-mov-entrada-fields');
    if (entradaFields) {
      entradaFields.hidden = !isEntrada;
    }
    const costPreviewEl = document.getElementById('mov-cost-preview');
    if (costPreviewEl) {
      costPreviewEl.hidden = !isEntrada;
      if (isEntrada) {
        const cp = buildCompraSubtotalPreview(state.formDraft.cantidad, state.formDraft.precio_unitario_cop, 'Sin precio (dejar vacío si no aplica).');
        costPreviewEl.textContent = cp.text;
        costPreviewEl.classList.toggle('termo-cost-preview--error', cp.isError);
        costPreviewEl.classList.toggle('termo-cost-preview--ok', cp.isOk);
      }
    }
  }

  function updateRecargaPreviewInPlace() {
    syncDraftFromDOM();
    const form = getActiveFormElement();
    const previewEl = document.getElementById('termo-recarga-total-preview');
    if (!form || !previewEl) return;
    const preview = buildRecargaPreview(state.formDraft);
    previewEl.textContent = preview.text;
    previewEl.classList.toggle('termo-cost-preview--error', preview.isError);
    previewEl.classList.toggle('termo-cost-preview--ok', preview.isOk);
  }

  function updateLoteCompraPreviewInPlace() {
    syncDraftFromDOM();
    if (state.editingLoteId) return;
    const form = getActiveFormElement();
    const previewEl = document.getElementById('lote-compra-preview');
    if (!form || !previewEl) return;
    const cp = buildCompraSubtotalPreview(
      state.formDraft.cantidad_inicial,
      state.formDraft.precio_unitario_cop,
      'Sin precio (dejar vacío si no aplica).',
      { allowZero: true }
    );
    previewEl.textContent = cp.text;
    previewEl.classList.toggle('termo-cost-preview--error', cp.isError);
    previewEl.classList.toggle('termo-cost-preview--ok', cp.isOk);
  }

  function updateEditEntradaPreviewInPlace() {
    syncDraftFromDOM();
    const form = getActiveFormElement();
    const previewEl = document.getElementById('termo-edit-entrada-preview');
    if (!form || !previewEl) return;
    const mov = state.editingMovId
      ? state.movimientos.find((m) => m.id === state.editingMovId && m.subtipo === 'entrada') || null
      : null;
    if (!mov) return;
    const qty = Math.trunc(Number(mov.cantidad) || 0);
    const cp = buildCompraSubtotalPreview(
      qty,
      state.formDraft.precio_unitario_cop,
      'Sin precio (dejar vacío si no aplica).'
    );
    previewEl.textContent = cp.text;
    previewEl.classList.toggle('termo-cost-preview--error', cp.isError);
    previewEl.classList.toggle('termo-cost-preview--ok', cp.isOk);
  }

  function syncFormFromEventTarget(formEl, containerEl) {
    if (!formEl) return;
    if (formEl.id === 'form-termo-movimiento') {
      updateMovPreviewInPlace();
    } else if (formEl.id === 'form-termo-recarga') {
      updateRecargaPreviewInPlace();
    } else if (formEl.id === 'form-termo-lote') {
      updateLoteCompraPreviewInPlace();
    } else if (formEl.id === 'form-termo-edit-entrada') {
      updateEditEntradaPreviewInPlace();
    } else if (formEl.id === 'form-termo-nitrogeno' || formEl.id === 'form-termo-config') {
      syncDraftFromDOM(containerEl);
    }
  }

  function renderInto(containerEl) {
    if (!containerEl) return;
    if (state.activePanel && state.formDraft) {
      syncDraftFromDOM(containerEl);
    }
    const todayISO = getTodayLocalISO();
    const analysis = analyzeNitrogeno(state.nitrogeno, state.reproConfig, todayISO);
    const summary = computeTermoSummary({
      lotes: state.lotes,
      movimientos: state.movimientos,
      recargasNitrogeno: state.recargasNitrogeno,
      periodo: state.summaryPeriod,
      todayISO
    });
    containerEl.innerHTML = `
      ${renderSummaryCardHTML(summary)}
      ${renderNitrogenoCardHTML(analysis)}
      ${renderRecargasCardHTML()}
      ${renderPajillasSectionHTML()}
    `;
  }

  function bindEvents(containerEl) {
    if (!containerEl) return;
    if (boundContainerEl === containerEl) return;
    if (boundContainerEl === null) {
      state.viewSession += 1;
    }
    boundContainerEl = containerEl;

    containerEl.addEventListener('click', (e) => {
      const periodBtn = e.target.closest('[data-summary-period]');
      if (periodBtn) {
        const nextPeriod = periodBtn.getAttribute('data-summary-period');
        if (nextPeriod === '90d' || nextPeriod === '365d' || nextPeriod === 'all') {
          syncDraftFromDOM(containerEl);
          state.summaryPeriod = nextPeriod;
          host.rerenderCurrentView(false);
        }
        return;
      }

      if (e.target.closest('#btn-termo-medir')) {
        if (state.isSaving || state.isDeleting) return;
        if (state.activePanel === 'nitro-form' && !state.nitroEsRecarga) {
          confirmDiscardIfDirty(() => closeActivePanel());
          return;
        }
        confirmDiscardIfDirty(() => openPanel('nitro-form', { esRecarga: false }));
        return;
      }

      if (e.target.closest('#btn-termo-recarga')) {
        if (state.isSaving || state.isDeleting) return;
        if (state.activePanel === 'nitro-form' && state.nitroEsRecarga) {
          confirmDiscardIfDirty(() => closeActivePanel());
          return;
        }
        confirmDiscardIfDirty(() => openPanel('nitro-form', { esRecarga: true }));
        return;
      }

      if (e.target.closest('#btn-termo-nueva-recarga')) {
        if (state.isSaving || state.isDeleting) return;
        if (state.activePanel === 'recarga-form' && !state.editingRecargaId) {
          confirmDiscardIfDirty(() => closeActivePanel());
          return;
        }
        confirmDiscardIfDirty(() => openPanel('recarga-form', { editingRecargaId: null }));
        return;
      }

      const editRecBtn = e.target.closest('[data-edit-recarga]');
      if (editRecBtn) {
        if (state.isSaving || state.isDeleting) return;
        const recId = editRecBtn.getAttribute('data-edit-recarga');
        confirmDiscardIfDirty(() => openPanel('recarga-form', { editingRecargaId: recId }));
        return;
      }

      const delRecBtn = e.target.closest('[data-delete-recarga]');
      if (delRecBtn) {
        confirmDeleteRecarga(delRecBtn.getAttribute('data-delete-recarga'));
        return;
      }

      if (e.target.closest('[data-toggle-recargas-all]')) {
        syncDraftFromDOM(containerEl);
        state.recargasShowAll = !state.recargasShowAll;
        host.rerenderCurrentView(false);
        return;
      }

      if (e.target.closest('[data-toggle-compras-all]')) {
        syncDraftFromDOM(containerEl);
        state.comprasShowAll = !state.comprasShowAll;
        host.rerenderCurrentView(false);
        return;
      }

      if (e.target.closest('#btn-termo-open-config')) {
        if (state.isSaving || state.isDeleting) return;
        if (state.activePanel === 'config-form') {
          confirmDiscardIfDirty(() => closeActivePanel());
          return;
        }
        confirmDiscardIfDirty(() => openPanel('config-form'));
        return;
      }

      if (e.target.closest('#btn-termo-nuevo-lote')) {
        if (state.isSaving || state.isDeleting) return;
        if (state.activePanel === 'lote-form' && !state.editingLoteId) {
          confirmDiscardIfDirty(() => closeActivePanel());
          return;
        }
        confirmDiscardIfDirty(() => openPanel('lote-form', { editingLoteId: null }));
        return;
      }

      if (e.target.closest('#btn-toggle-nitro-history')) {
        syncDraftFromDOM(containerEl);
        state.nitroHistoryOpen = !state.nitroHistoryOpen;
        host.rerenderCurrentView(false);
        return;
      }

      if (e.target.closest('[data-action="termo-cancel-panel"]')) {
        if (state.isSaving) return;
        confirmDiscardIfDirty(() => closeActivePanel());
        return;
      }

      if (e.target.closest('[data-action="termo-clear-filters"]')) {
        state.filterCanastilla = 'Todas';
        state.searchQuery = '';
        const inp = containerEl.querySelector('#input-termo-search');
        const clr = containerEl.querySelector('#btn-clear-termo-search');
        if (inp) inp.value = '';
        if (clr) clr.hidden = true;
        updateLotesResultsInPlace();
        return;
      }

      if (e.target.closest('#btn-clear-termo-search')) {
        state.searchQuery = '';
        const inp = containerEl.querySelector('#input-termo-search');
        const clr = containerEl.querySelector('#btn-clear-termo-search');
        if (inp) {
          inp.value = '';
          inp.focus();
        }
        if (clr) clr.hidden = true;
        updateLotesResultsInPlace();
        return;
      }

      const canBtn = e.target.closest('[data-filter-canastilla]');
      if (canBtn) {
        const nextCan = canBtn.getAttribute('data-filter-canastilla') || 'Todas';
        const activeLoteId = getActiveLoteCardPanelLoteId();
        if (activeLoteId && nextCan !== 'Todas') {
          const activeLote = state.lotes.find((l) => l.id === activeLoteId) || null;
          if (!activeLote || String(activeLote.canastilla) !== String(nextCan)) {
            confirmDiscardIfDirty(() => {
              state.filterCanastilla = nextCan;
              closeActivePanel({ rerender: false });
              updateLotesResultsInPlace();
            });
            return;
          }
        }
        state.filterCanastilla = nextCan;
        updateLotesResultsInPlace();
        return;
      }

      const entradaBtn = e.target.closest('[data-open-entrada]');
      if (entradaBtn) {
        if (state.isSaving || state.isDeleting) return;
        const loteId = entradaBtn.getAttribute('data-open-entrada');
        if (
          state.activePanel === 'mov-form' &&
          state.movLoteId === loteId &&
          state.formDraft &&
          state.formDraft.operacion === 'entrada'
        ) {
          confirmDiscardIfDirty(() => closeActivePanel());
          return;
        }
        confirmDiscardIfDirty(() => openPanel('mov-form', { loteId, operacion: 'entrada' }));
        return;
      }

      const editEntradaBtn = e.target.closest('[data-edit-entrada]');
      if (editEntradaBtn) {
        if (state.isSaving || state.isDeleting) return;
        const movId = editEntradaBtn.getAttribute('data-edit-entrada');
        const context = editEntradaBtn.getAttribute('data-edit-context') || 'compras';
        confirmDiscardIfDirty(() => openPanel('edit-entrada-form', { movId, context }));
        return;
      }

      const movBtn = e.target.closest('[data-open-mov]');
      if (movBtn) {
        if (state.isSaving || state.isDeleting) return;
        const loteId = movBtn.getAttribute('data-open-mov');
        if (
          state.activePanel === 'mov-form' &&
          state.movLoteId === loteId &&
          (!state.formDraft || state.formDraft.operacion !== 'entrada')
        ) {
          confirmDiscardIfDirty(() => closeActivePanel());
          return;
        }
        confirmDiscardIfDirty(() => openPanel('mov-form', { loteId, operacion: 'merma' }));
        return;
      }

      const editBtn = e.target.closest('[data-edit-lote]');
      if (editBtn) {
        if (state.isSaving || state.isDeleting) return;
        const loteId = editBtn.getAttribute('data-edit-lote');
        confirmDiscardIfDirty(() => openPanel('lote-form', { editingLoteId: loteId }));
        return;
      }

      const histBtn = e.target.closest('[data-toggle-lote-history]');
      if (histBtn) {
        const loteId = histBtn.getAttribute('data-toggle-lote-history');
        if (state.expandedLoteHistoryIds.has(loteId)) {
          if (
            state.activePanel === 'edit-entrada-form' &&
            state.editEntradaContext === 'lote' &&
            getActiveLoteCardPanelLoteId() === loteId
          ) {
            confirmDiscardIfDirty(() => {
              state.expandedLoteHistoryIds.delete(loteId);
              closeActivePanel();
            });
            return;
          }
          syncDraftFromDOM(containerEl);
          state.expandedLoteHistoryIds.delete(loteId);
        } else {
          syncDraftFromDOM(containerEl);
          state.expandedLoteHistoryIds.add(loteId);
        }
        host.rerenderCurrentView(false);
        return;
      }

      const delLoteBtn = e.target.closest('[data-delete-lote]');
      if (delLoteBtn) {
        confirmDeleteLote(delLoteBtn.getAttribute('data-delete-lote'));
        return;
      }

      const delNitroBtn = e.target.closest('[data-delete-nitro]');
      if (delNitroBtn) {
        confirmDeleteNitro(delNitroBtn.getAttribute('data-delete-nitro'));
      }
    });

    containerEl.addEventListener('input', (e) => {
      if (e.target.id === 'input-termo-search') {
        state.searchQuery = e.target.value;
        const clr = containerEl.querySelector('#btn-clear-termo-search');
        if (clr) clr.hidden = !state.searchQuery;
        if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
        const session = state.viewSession;
        searchDebounceTimer = setTimeout(() => {
          searchDebounceTimer = null;
          if (session !== state.viewSession) return;
          updateLotesResultsInPlace();
        }, 60);
        return;
      }
      syncFormFromEventTarget(e.target.closest(TERMO_FORMS_SELECTOR), containerEl);
    });

    containerEl.addEventListener('change', (e) => {
      syncFormFromEventTarget(e.target.closest(TERMO_FORMS_SELECTOR), containerEl);
    });

    containerEl.addEventListener('submit', (e) => {
      if (e.target.id === 'form-termo-lote') {
        e.preventDefault();
        handleSaveLote(e.target);
      } else if (e.target.id === 'form-termo-movimiento') {
        e.preventDefault();
        handleSaveMovimiento(e.target);
      } else if (e.target.id === 'form-termo-edit-entrada') {
        e.preventDefault();
        handleSaveEditEntrada();
      } else if (e.target.id === 'form-termo-recarga') {
        e.preventDefault();
        handleSaveRecarga();
      } else if (e.target.id === 'form-termo-nitrogeno') {
        e.preventDefault();
        handleSaveNitrogeno();
      } else if (e.target.id === 'form-termo-config') {
        e.preventDefault();
        handleSaveConfig();
      }
    });
  }

  function init(hostApi) {
    if (hostApi && typeof hostApi === 'object') {
      host = Object.assign({}, host, hostApi);
    }
  }

  function teardown(_nextViewName) {
    state.viewSession += 1;
    clearFocusTimer();
    if (searchDebounceTimer) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
    boundContainerEl = null;
  }

  function onBeforeEnter(_viewName, _params, _options) {
    state.viewSession += 1;
    state.termoNotice = '';
    state.nitroNotice = '';
    state.recargaNotice = '';
  }

  global.CG_TERMO = Object.freeze({
    TIPO_LOTE,
    TIPO_MOVIMIENTO,
    TIPO_NITROGENO,
    TIPO_RECARGA_NITROGENO,
    TIPOS_SEMEN,
    SUBTIPOS_MOVIMIENTO,
    CANASTILLAS,
    PERIOD_OPTIONS,
    init,
    bootstrap: () => ensureLoaded(true),
    onAfterDataSync: reloadFromDB,
    onBeforeEnter,
    reloadFromDB,
    renderInto,
    bindEvents,
    teardown,
    hasUnsavedChanges,
    discardUnsavedChanges,
    closeActivePanel,
    getLotes: () => state.lotes.slice(),
    getMovimientos: () => state.movimientos.slice(),
    getNitrogeno: () => state.nitrogeno.slice(),
    getRecargasNitrogeno: () => state.recargasNitrogeno.slice(),
    getReproConfig: () => Object.assign({}, state.reproConfig),
    getOperationFlags: () => ({ isSaving: state.isSaving, isDeleting: state.isDeleting }),
    // Helpers puros exportados para pruebas y módulos futuros
    getTodayLocalISO,
    parseLocalDateParts,
    addCalendarDays,
    diffCalendarDays,
    validateCOPInput,
    parseCOPAmount,
    formatCOP,
    formatCOPOrEmpty,
    formatCOPTotal,
    validateLitrosInput,
    formatLitros,
    calculateMovimientosSum,
    calculateLoteStock,
    getLoteStockStatus,
    validateLocalMovement,
    sortNitrogenoRecords,
    analyzeNitrogeno,
    computeRecargaTotalCOP,
    sortRecargasNitrogeno,
    getLastNitrogenoPricePerLiter,
    getLoteRefPriceCOP,
    getLastLoteUnitPriceCOP,
    computeLoteReferenceCost,
    buildCompraSubtotalPreview,
    getStrawPurchaseHistory,
    computeTermoSummary
  });
})(typeof window !== 'undefined' ? window : globalThis);
