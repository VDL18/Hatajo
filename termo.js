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

  const EPS = 1e-9;
  const MIN_DAYS_FOR_RATE = 3;
  const VACUUM_FACTOR = 1.6;
  const VACUUM_MIN_DEFICIT_CM = 3;
  const RATE_WINDOW_SIZE = 3;
  const TERMO_PANEL_OVERLAY_TYPE = 'termo-panel';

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
    lotes: [],
    movimientos: [],
    nitrogeno: [],
    reproConfig: DB.normalizeReproConfig(DB.DEFAULT_REPRO_CONFIG),

    // Filtros y paneles desplegables
    filterCanastilla: 'Todas',
    searchQuery: '',
    expandedLoteHistoryIds: new Set(),
    nitroHistoryOpen: false,

    // Formulario inline activo (solo uno a la vez)
    activePanel: null, // null | 'lote-form' | 'mov-form' | 'nitro-form' | 'config-form'
    editingLoteId: null,
    movLoteId: null,
    nitroEsRecarga: false,
    formDraft: null,
    formInitialSnapshot: '',
    formError: '',
    isSaving: false,

    // Avisos transitorios
    termoNotice: '',
    nitroNotice: ''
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

  function formatCOP(val) {
    if (val === null || typeof val === 'undefined' || val === '') return '';
    const num = Number(val);
    if (!Number.isFinite(num)) return '';
    try {
      return '$ ' + Math.round(num).toLocaleString('es-CO');
    } catch (_e) {
      return '$ ' + Math.round(num);
    }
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
     Carga desde ControlGanaderoDB
     ======================================================================== */

  async function reloadFromDB() {
    const [rawRecords, reproConfig] = await Promise.all([
      DB.getAll('termo_semen'),
      DB.ensureReproConfigSeeded()
    ]);

    const lotes = [];
    const movimientos = [];
    const nitrogeno = [];

    (rawRecords || []).forEach((rec) => {
      if (!rec || rec.deleted === true) return;
      if (rec.tipo === TIPO_LOTE) {
        lotes.push(rec);
      } else if (rec.tipo === TIPO_MOVIMIENTO) {
        movimientos.push(rec);
      } else if (rec.tipo === TIPO_NITROGENO) {
        nitrogeno.push(rec);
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
    state.movimientos = movimientos;
    state.nitrogeno = nitrogeno;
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

  function createLoteDraft(existingLote = null) {
    if (existingLote) {
      return {
        toro_nombre: String(existingLote.toro_nombre || ''),
        toro_codigo: String(existingLote.toro_codigo || ''),
        raza: String(existingLote.raza || ''),
        tipo_semen: TIPOS_SEMEN.includes(existingLote.tipo_semen) ? existingLote.tipo_semen : TIPOS_SEMEN[0],
        canastilla: String(CANASTILLAS.includes(Number(existingLote.canastilla)) ? Number(existingLote.canastilla) : 1),
        baston_gobleta: String(existingLote.baston_gobleta || ''),
        cantidad_inicial: String(Number.isFinite(Number(existingLote.cantidad_inicial)) ? Math.trunc(Number(existingLote.cantidad_inicial)) : 0),
        proveedor: String(existingLote.proveedor || ''),
        costo_unitario: (existingLote.costo_unitario !== null && typeof existingLote.costo_unitario !== 'undefined' && existingLote.costo_unitario !== '')
          ? String(existingLote.costo_unitario)
          : '',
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
      proveedor: '',
      costo_unitario: '',
      notas: ''
    };
  }

  function createMovDraft() {
    return {
      operacion: 'merma', // 'merma' | 'entrada' | 'ajuste_pos' | 'ajuste_neg'
      cantidad: '',
      fecha: getTodayLocalISO(),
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

  function syncDraftFromDOM() {
    if (!state.activePanel || !state.formDraft || typeof document === 'undefined') return;

    if (state.activePanel === 'lote-form') {
      const form = document.getElementById('form-termo-lote');
      if (!form) return;
      const val = (id) => {
        const el = form.querySelector(`#${id}`);
        return el ? el.value : '';
      };
      state.formDraft = {
        toro_nombre: val('termo-lote-toro'),
        toro_codigo: val('termo-lote-codigo'),
        raza: val('termo-lote-raza'),
        tipo_semen: val('termo-lote-tipo-semen') || TIPOS_SEMEN[0],
        canastilla: val('termo-lote-canastilla') || '1',
        baston_gobleta: val('termo-lote-baston'),
        cantidad_inicial: val('termo-lote-cantidad-inicial'),
        proveedor: val('termo-lote-proveedor'),
        costo_unitario: val('termo-lote-costo'),
        notas: val('termo-lote-notas')
      };
      return;
    }

    if (state.activePanel === 'mov-form') {
      const form = document.getElementById('form-termo-movimiento');
      if (!form) return;
      const val = (id) => {
        const el = form.querySelector(`#${id}`);
        return el ? el.value : '';
      };
      const opRadio = form.querySelector('input[name="termo_mov_operacion"]:checked');
      state.formDraft = {
        operacion: opRadio ? opRadio.value : (state.formDraft.operacion || 'merma'),
        cantidad: val('termo-mov-cantidad'),
        fecha: val('termo-mov-fecha'),
        motivo: val('termo-mov-motivo')
      };
      return;
    }

    if (state.activePanel === 'nitro-form') {
      const form = document.getElementById('form-termo-nitrogeno');
      if (!form) return;
      const val = (id) => {
        const el = form.querySelector(`#${id}`);
        return el ? el.value : '';
      };
      state.formDraft = {
        fecha: val('termo-nitro-fecha'),
        nivel_cm: val('termo-nitro-nivel'),
        es_recarga: Boolean(state.nitroEsRecarga),
        notas: val('termo-nitro-notas')
      };
      return;
    }

    if (state.activePanel === 'config-form') {
      const form = document.getElementById('form-termo-config');
      if (!form) return;
      const val = (id) => {
        const el = form.querySelector(`#${id}`);
        return el ? el.value : '';
      };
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
    return buildDraftSnapshot(state.activePanel, state.formDraft) !== state.formInitialSnapshot;
  }

  function discardUnsavedChanges() {
    state.activePanel = null;
    state.editingLoteId = null;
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
    discardUnsavedChanges();
    state.termoNotice = '';
    state.nitroNotice = '';

    if (panel === 'lote-form') {
      const lote = options.editingLoteId
        ? state.lotes.find((l) => l.id === options.editingLoteId) || null
        : null;
      state.activePanel = 'lote-form';
      state.editingLoteId = lote ? lote.id : null;
      state.formDraft = createLoteDraft(lote);
    } else if (panel === 'mov-form') {
      state.activePanel = 'mov-form';
      state.movLoteId = options.loteId || null;
      state.formDraft = createMovDraft();
    } else if (panel === 'nitro-form') {
      state.activePanel = 'nitro-form';
      state.nitroEsRecarga = Boolean(options.esRecarga);
      state.formDraft = createNitroDraft(state.nitroEsRecarga);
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
    if (typeof document === 'undefined' || !state.activePanel) return;
    setTimeout(() => {
      const focusMap = {
        'lote-form': 'termo-lote-toro',
        'mov-form': 'termo-mov-cantidad',
        'nitro-form': 'termo-nitro-nivel',
        'config-form': 'termo-cfg-min-cm'
      };
      const el = document.getElementById(focusMap[state.activePanel] || '');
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
      <form id="form-termo-nitrogeno" class="inline-panel termo-form-panel" novalidate>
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
      <form id="form-termo-config" class="inline-panel termo-form-panel" novalidate>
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
              type="number"
              id="termo-cfg-dias-med"
              class="form-input"
              inputmode="numeric"
              step="1"
              min="1"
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
              type="number"
              id="termo-cfg-stock-bajo"
              class="form-input"
              inputmode="numeric"
              step="1"
              min="0"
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
            class="btn btn--danger-outline btn--sm termo-history-item__del"
            data-delete-nitro="${esc(r.id)}"
            aria-label="Eliminar medición del ${esc(r.fecha)}"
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
          >
            Medir con regla
          </button>
          <button
            type="button"
            id="btn-termo-recarga"
            class="btn btn--earth"
            aria-expanded="${state.activePanel === 'nitro-form' && state.nitroEsRecarga ? 'true' : 'false'}"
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
     Renderizado — Sección Pajillas
     ======================================================================== */

  function renderLoteFormHTML() {
    const draft = state.formDraft || createLoteDraft(null);
    const isEditing = Boolean(state.editingLoteId);
    const tipoOptions = TIPOS_SEMEN.map((t) => (
      `<option value="${esc(t)}"${draft.tipo_semen === t ? ' selected' : ''}>${esc(t)}</option>`
    )).join('');
    const canastillaOptions = CANASTILLAS.map((n) => (
      `<option value="${n}"${String(draft.canastilla) === String(n) ? ' selected' : ''}>Canastilla ${n}</option>`
    )).join('');
    const razaSuggestions = BREED_SUGGESTIONS.map((r) => `<option value="${esc(r)}"></option>`).join('');

    return `
      <form id="form-termo-lote" class="field-card field-card--highlight termo-form-card" novalidate>
        <div class="field-card__header">
          <div>
            <h3 class="field-card__title">${isEditing ? 'Editar lote de pajillas' : 'Nuevo lote de pajillas'}</h3>
            <p class="field-card__subtitle">El stock se calcula automáticamente a partir de la cantidad inicial y sus movimientos.</p>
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
          <div class="form-field">
            <label class="form-label" for="termo-lote-cantidad-inicial">Cantidad inicial *</label>
            <input
              type="number"
              id="termo-lote-cantidad-inicial"
              class="form-input"
              inputmode="numeric"
              step="1"
              min="0"
              value="${esc(draft.cantidad_inicial)}"
              required
            >
          </div>
          <div class="form-field">
            <label class="form-label" for="termo-lote-costo">Costo unitario (COP, opcional)</label>
            <input
              type="number"
              id="termo-lote-costo"
              class="form-input"
              inputmode="decimal"
              step="100"
              min="0"
              placeholder="Ej. 85000"
              value="${esc(draft.costo_unitario)}"
            >
          </div>
        </div>

        <div class="form-field" style="margin-top:12px;">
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
          <button type="button" class="btn btn--secondary" data-action="termo-cancel-panel">Cancelar</button>
          ${isEditing
            ? `<button type="button" class="btn btn--danger-outline" data-delete-lote="${esc(state.editingLoteId)}">Eliminar lote</button>`
            : ''}
        </div>
      </form>
    `;
  }

  function computeSignedFromMovDraft(draft) {
    const raw = String(draft.cantidad || '').trim();
    if (!raw || !/^\d+$/.test(raw)) return null;
    const absQty = parseInt(raw, 10);
    if (!Number.isFinite(absQty) || absQty <= 0) return null;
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
    const parsed = computeSignedFromMovDraft(draft);
    if (!parsed) {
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
    const draft = state.formDraft || createMovDraft();
    const preview = buildMovPreviewText(currentStock, draft);
    const todayISO = getTodayLocalISO();
    const ops = [
      { value: 'merma', label: 'Merma (-)' },
      { value: 'entrada', label: 'Entrada (+)' },
      { value: 'ajuste_pos', label: 'Ajuste (+)' },
      { value: 'ajuste_neg', label: 'Ajuste (-)' }
    ];

    return `
      <form id="form-termo-movimiento" class="inline-panel termo-form-panel" data-lote-id="${esc(lote.id)}" novalidate>
        <h4 class="inline-panel__title">Ajuste / Merma — ${esc(lote.toro_nombre || 'Lote')}</h4>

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
              type="number"
              id="termo-mov-cantidad"
              class="form-input"
              inputmode="numeric"
              step="1"
              min="1"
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

        <div class="btn-row">
          <button type="submit" id="btn-save-termo-mov" class="btn btn--primary"${state.isSaving ? ' disabled' : ''}>
            Guardar movimiento
          </button>
          <button type="button" class="btn btn--secondary" data-action="termo-cancel-panel">Cancelar</button>
        </div>
      </form>
    `;
  }

  function renderLoteHistoryHTML(lote, movs) {
    const rows = movs.map((m) => {
      const qty = Math.trunc(Number(m.cantidad) || 0);
      const qtyStr = qty > 0 ? `+${qty}` : `${qty}`;
      const qtyCls = qty < 0 ? 'termo-mov-qty--neg' : 'termo-mov-qty--pos';
      const label = SUBTIPO_LABELS[m.subtipo] || String(m.subtipo || 'Movimiento');
      return `
        <li class="termo-history-item">
          <div class="termo-history-item__main">
            <div class="termo-history-item__top">
              <strong class="termo-mov-qty ${qtyCls}">${esc(qtyStr)}</strong>
              <span class="termo-tag">${esc(label)}</span>
              <span class="termo-history-item__date">${esc(formatDateDisplay(m.fecha))}</span>
              ${m.reproduccion_id ? '<span class="termo-tag termo-tag--ok">Vinculada a IA</span>' : ''}
            </div>
            ${m.motivo ? `<div class="termo-history-item__note">${esc(m.motivo)}</div>` : ''}
          </div>
        </li>
      `;
    }).join('');

    const inicial = Number.isFinite(Number(lote.cantidad_inicial)) ? Math.trunc(Number(lote.cantidad_inicial)) : 0;
    return `
      <ul class="termo-history-list">
        ${rows}
        <li class="termo-history-item termo-history-item--base">
          <div class="termo-history-item__main">
            <div class="termo-history-item__top">
              <strong>+${inicial}</strong>
              <span class="termo-tag">Cantidad inicial</span>
            </div>
          </div>
        </li>
      </ul>
    `;
  }

  function getFilteredLotes() {
    const q = normalizeSearchText(state.searchQuery);
    const canFilter = String(state.filterCanastilla || 'Todas');

    return state.lotes.filter((lote) => {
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
    const isHistoryOpen = state.expandedLoteHistoryIds.has(lote.id);
    const isMovOpen = state.activePanel === 'mov-form' && state.movLoteId === lote.id;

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
    const costoLabel = formatCOP(lote.costo_unitario);
    if (costoLabel) extraParts.push(`Costo: ${costoLabel}`);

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

        <div class="termo-lote-card__actions">
          <button
            type="button"
            class="btn btn--secondary btn--sm"
            data-open-mov="${esc(lote.id)}"
            aria-expanded="${isMovOpen ? 'true' : 'false'}"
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
            class="btn btn--primary btn--sm"
            aria-expanded="${state.activePanel === 'lote-form' && !state.editingLoteId ? 'true' : 'false'}"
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

        <div class="search-box search-box--compact">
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

        <div class="termo-canastilla-bar" role="group" aria-label="Filtrar por canastilla">
          ${pillsHTML}
        </div>

        <div id="termo-lotes-results">
          ${renderLotesResultsInner()}
        </div>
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

  async function handleSaveLote(form) {
    if (state.isSaving) return;
    syncDraftFromDOM();
    const d = state.formDraft;
    const toroNombre = String(d.toro_nombre || '').trim();
    if (!toroNombre) {
      state.formError = 'Escriba el nombre del toro.';
      host.rerenderCurrentView(false);
      return;
    }

    const rawInit = String(d.cantidad_inicial || '').trim();
    if (rawInit === '' || !/^\d+$/.test(rawInit)) {
      state.formError = 'La cantidad inicial debe ser un entero mayor o igual a 0.';
      host.rerenderCurrentView(false);
      return;
    }
    const cantidadInicial = parseInt(rawInit, 10);

    const canastilla = parseInt(d.canastilla, 10);
    if (!CANASTILLAS.includes(canastilla)) {
      state.formError = 'Seleccione una canastilla válida (1 a 6).';
      host.rerenderCurrentView(false);
      return;
    }

    let costoUnitario = null;
    const rawCosto = String(d.costo_unitario || '').trim();
    if (rawCosto !== '') {
      const parsedCosto = Number(rawCosto);
      if (!Number.isFinite(parsedCosto) || parsedCosto < 0) {
        state.formError = 'El costo unitario debe ser un número mayor o igual a 0.';
        host.rerenderCurrentView(false);
        return;
      }
      costoUnitario = parsedCosto;
    }

    const isEditing = Boolean(state.editingLoteId);
    if (isEditing) {
      const movSum = calculateMovimientosSum(state.editingLoteId, state.movimientos);
      if (cantidadInicial + movSum < 0) {
        state.formError = `Con los movimientos registrados (${movSum}), la cantidad inicial mínima es ${Math.abs(movSum)} para no dejar el lote negativo.`;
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
      cantidad_inicial: cantidadInicial,
      proveedor: String(d.proveedor || '').trim(),
      costo_unitario: costoUnitario,
      notas: String(d.notas || '').trim(),
      deleted: false
    };
    if (isEditing) {
      record.id = state.editingLoteId;
    }

    state.formError = '';
    state.isSaving = true;
    setSaveButtonDisabled('btn-save-termo-lote', true);
    try {
      await DB.put('termo_semen', record);
      await reloadFromDB();
      await host.refreshStats();
      closeActivePanel({ rerender: false });
      state.termoNotice = isEditing ? `Lote "${toroNombre}" actualizado.` : `Lote "${toroNombre}" registrado.`;
      host.rerenderCurrentView(false);
      host.showToast(state.termoNotice);
    } catch (err) {
      host.reportError(err, 'Error guardando lote de pajillas');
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

    state.formError = '';
    state.isSaving = true;
    setSaveButtonDisabled('btn-save-termo-mov', true);
    try {
      await DB.put('termo_semen', record);
      await reloadFromDB();
      await host.refreshStats();
      state.expandedLoteHistoryIds.add(lote.id);
      closeActivePanel({ rerender: false });
      state.termoNotice = `Movimiento guardado (${parsed.signed > 0 ? '+' : ''}${parsed.signed}) en "${lote.toro_nombre}". Nuevo stock: ${check.resultingStock}.`;
      host.rerenderCurrentView(false);
      host.showToast(`Stock actualizado: ${check.resultingStock} pajilla(s).`);
    } catch (err) {
      host.reportError(err, 'Error guardando movimiento de pajillas');
    } finally {
      state.isSaving = false;
      setSaveButtonDisabled('btn-save-termo-mov', false);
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

    state.formError = '';
    state.isSaving = true;
    setSaveButtonDisabled('btn-save-termo-nitro', true);
    try {
      await DB.put('termo_semen', record);
      await reloadFromDB();
      await host.refreshStats();
      closeActivePanel({ rerender: false });
      state.nitroNotice = esRecarga
        ? `Recarga registrada: ${formatDecimal(record.nivel_cm, 1)} cm el ${formatDateDisplay(fecha)}.`
        : `Medición registrada: ${formatDecimal(record.nivel_cm, 1)} cm el ${formatDateDisplay(fecha)}.`;
      host.rerenderCurrentView(false);
      host.showToast(state.nitroNotice);
    } catch (err) {
      host.reportError(err, 'Error guardando medición de nitrógeno');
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
    const diasMed = Number(d.nitrogeno_dias_medicion);
    const tasa = Number(d.nitrogeno_tasa_default_cm_dia);
    const stockBajo = Number(d.stock_bajo_umbral);

    if (String(d.nitrogeno_min_cm).trim() === '' || !Number.isFinite(minCm) || minCm < 0) {
      state.formError = 'El nivel mínimo debe ser un número mayor o igual a 0.';
      host.rerenderCurrentView(false);
      return;
    }
    if (!Number.isFinite(diasMed) || !Number.isInteger(diasMed) || diasMed < 1) {
      state.formError = 'Los días entre mediciones deben ser un entero mayor o igual a 1.';
      host.rerenderCurrentView(false);
      return;
    }
    if (!Number.isFinite(tasa) || tasa <= 0) {
      state.formError = 'La tasa por defecto debe ser mayor que 0 cm/día.';
      host.rerenderCurrentView(false);
      return;
    }
    if (String(d.stock_bajo_umbral).trim() === '' || !Number.isFinite(stockBajo) || !Number.isInteger(stockBajo) || stockBajo < 0) {
      state.formError = 'El umbral de stock bajo debe ser un entero mayor o igual a 0.';
      host.rerenderCurrentView(false);
      return;
    }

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
      closeActivePanel({ rerender: false });
      state.nitroNotice = 'Ajustes guardados localmente.';
      host.rerenderCurrentView(false);
      host.showToast('Ajustes de termo guardados.');
    } catch (err) {
      host.reportError(err, 'Error guardando ajustes de termo');
    } finally {
      state.isSaving = false;
      setSaveButtonDisabled('btn-save-termo-config', false);
    }
  }

  function confirmDeleteLote(loteId) {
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
    host.openConfirmModal({
      pushHistory: true,
      unwindBeforeLeave: true,
      title: 'Eliminar lote',
      message: `${stockPrefix}¿Desea marcar como eliminado el lote "${lote.toro_nombre}"? El historial se conserva como borrado lógico para sincronización segura.`,
      stayLabel: 'Cancelar',
      leaveLabel: 'Eliminar',
      onLeave: async () => {
        try {
          await DB.softDelete('termo_semen', lote.id);
          await reloadFromDB();
          await host.refreshStats();
          closeActivePanel({ rerender: false });
          state.termoNotice = `Lote "${lote.toro_nombre}" eliminado.`;
          host.rerenderCurrentView(false);
          host.showToast('Lote eliminado.');
        } catch (err) {
          host.reportError(err, 'Error eliminando lote');
        }
      }
    });
  }

  function confirmDeleteNitro(nitroId) {
    const rec = state.nitrogeno.find((r) => r.id === nitroId);
    if (!rec) return;
    host.openConfirmModal({
      pushHistory: true,
      unwindBeforeLeave: true,
      title: 'Eliminar medición',
      message: `¿Desea eliminar el registro del ${formatDateDisplay(rec.fecha)} (${formatDecimal(rec.nivel_cm, 1)} cm)?`,
      stayLabel: 'Cancelar',
      leaveLabel: 'Eliminar',
      onLeave: async () => {
        try {
          await DB.softDelete('termo_semen', rec.id);
          await reloadFromDB();
          await host.refreshStats();
          state.nitroNotice = 'Registro de nitrógeno eliminado.';
          host.rerenderCurrentView(false);
          host.showToast('Registro eliminado.');
        } catch (err) {
          host.reportError(err, 'Error eliminando medición de nitrógeno');
        }
      }
    });
  }

  /* ========================================================================
     Renderizado Principal y Enlace de Eventos
     ======================================================================== */

  function updateLotesResultsInPlace() {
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
    const form = document.getElementById('form-termo-movimiento');
    const previewEl = document.getElementById('mov-stock-preview');
    if (!form || !previewEl) return;
    syncDraftFromDOM();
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
  }

  function renderInto(containerEl) {
    if (!containerEl) return;
    const analysis = analyzeNitrogeno(state.nitrogeno, state.reproConfig, getTodayLocalISO());
    containerEl.innerHTML = `
      ${renderNitrogenoCardHTML(analysis)}
      ${renderPajillasSectionHTML()}
    `;
  }

  function bindEvents(containerEl) {
    if (!containerEl) return;
    if (boundContainerEl === containerEl) return;
    boundContainerEl = containerEl;

    containerEl.addEventListener('click', (e) => {
      if (e.target.closest('#btn-termo-medir')) {
        if (state.activePanel === 'nitro-form' && !state.nitroEsRecarga) {
          confirmDiscardIfDirty(() => closeActivePanel());
          return;
        }
        confirmDiscardIfDirty(() => openPanel('nitro-form', { esRecarga: false }));
        return;
      }

      if (e.target.closest('#btn-termo-recarga')) {
        if (state.activePanel === 'nitro-form' && state.nitroEsRecarga) {
          confirmDiscardIfDirty(() => closeActivePanel());
          return;
        }
        confirmDiscardIfDirty(() => openPanel('nitro-form', { esRecarga: true }));
        return;
      }

      if (e.target.closest('#btn-termo-open-config')) {
        if (state.activePanel === 'config-form') {
          confirmDiscardIfDirty(() => closeActivePanel());
          return;
        }
        confirmDiscardIfDirty(() => openPanel('config-form'));
        return;
      }

      if (e.target.closest('#btn-termo-nuevo-lote')) {
        if (state.activePanel === 'lote-form' && !state.editingLoteId) {
          confirmDiscardIfDirty(() => closeActivePanel());
          return;
        }
        confirmDiscardIfDirty(() => openPanel('lote-form', { editingLoteId: null }));
        return;
      }

      if (e.target.closest('#btn-toggle-nitro-history')) {
        state.nitroHistoryOpen = !state.nitroHistoryOpen;
        host.rerenderCurrentView(false);
        return;
      }

      if (e.target.closest('[data-action="termo-cancel-panel"]')) {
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
        state.filterCanastilla = canBtn.getAttribute('data-filter-canastilla') || 'Todas';
        updateLotesResultsInPlace();
        return;
      }

      const movBtn = e.target.closest('[data-open-mov]');
      if (movBtn) {
        const loteId = movBtn.getAttribute('data-open-mov');
        if (state.activePanel === 'mov-form' && state.movLoteId === loteId) {
          confirmDiscardIfDirty(() => closeActivePanel());
          return;
        }
        confirmDiscardIfDirty(() => openPanel('mov-form', { loteId }));
        return;
      }

      const editBtn = e.target.closest('[data-edit-lote]');
      if (editBtn) {
        const loteId = editBtn.getAttribute('data-edit-lote');
        confirmDiscardIfDirty(() => openPanel('lote-form', { editingLoteId: loteId }));
        return;
      }

      const histBtn = e.target.closest('[data-toggle-lote-history]');
      if (histBtn) {
        const loteId = histBtn.getAttribute('data-toggle-lote-history');
        if (state.expandedLoteHistoryIds.has(loteId)) {
          state.expandedLoteHistoryIds.delete(loteId);
        } else {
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
        searchDebounceTimer = setTimeout(updateLotesResultsInPlace, 60);
        return;
      }
      if (e.target.closest('#form-termo-movimiento')) {
        updateMovPreviewInPlace();
      }
    });

    containerEl.addEventListener('change', (e) => {
      if (e.target.closest('#form-termo-movimiento')) {
        updateMovPreviewInPlace();
      }
    });

    containerEl.addEventListener('submit', (e) => {
      if (e.target.id === 'form-termo-lote') {
        e.preventDefault();
        handleSaveLote(e.target);
      } else if (e.target.id === 'form-termo-movimiento') {
        e.preventDefault();
        handleSaveMovimiento(e.target);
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
    if (searchDebounceTimer) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
    boundContainerEl = null;
  }

  function onBeforeEnter(_viewName, _params, _options) {
    state.termoNotice = '';
    state.nitroNotice = '';
  }

  global.CG_TERMO = Object.freeze({
    TIPO_LOTE,
    TIPO_MOVIMIENTO,
    TIPO_NITROGENO,
    TIPOS_SEMEN,
    SUBTIPOS_MOVIMIENTO,
    CANASTILLAS,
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
    getReproConfig: () => Object.assign({}, state.reproConfig),
    // Helpers puros exportados para pruebas y módulos futuros
    getTodayLocalISO,
    parseLocalDateParts,
    diffCalendarDays,
    calculateMovimientosSum,
    calculateLoteStock,
    getLoteStockStatus,
    validateLocalMovement,
    sortNitrogenoRecords,
    analyzeNitrogeno
  });
})(typeof window !== 'undefined' ? window : globalThis);
