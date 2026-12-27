/**
 * Hatajo — Módulo de Sanidad, Vacunaciones y Retiros
 * Almacén: manejo_sanidad (ControlGanaderoDB v1)
 * Cero dependencias externas · ES6+ estándar · Rutas estrictamente relativas
 */
(function (global) {
  'use strict';

  const DB = global.CG_DB;
  if (!DB) {
    throw new Error('El módulo de base de datos (CG_DB) no está disponible para Sanidad.');
  }

  /* ========================================================================
     Constantes de Dominio
     ======================================================================== */

  const TIPOS_SANIDAD = Object.freeze([
    { id: 'vacunacion', label: 'Vacunación' },
    { id: 'desparasitacion', label: 'Desparasitación' },
    { id: 'bano', label: 'Baño / Ectoparásitos' },
    { id: 'vitamina', label: 'Vitamina / Mineral' },
    { id: 'tratamiento', label: 'Tratamiento' },
    { id: 'otro', label: 'Otro' }
  ]);

  const TIPO_LABEL_MAP = Object.freeze(
    TIPOS_SANIDAD.reduce((acc, item) => {
      acc[item.id] = item.label;
      return acc;
    }, {})
  );

  const SANIDAD_TABS = Object.freeze([
    { id: 'retiros', label: 'Retiros activos' },
    { id: 'jornada', label: 'Jornada por lote' },
    { id: 'historial', label: 'Historial' }
  ]);

  const MAX_RETIRO_DIAS = 365;
  const SIN_LOTE_FILTER_TOKEN = '__SIN_LOTE__';
  const HISTORY_PAGE_SIZE = 60;
  const MS_PER_DAY = 86400000;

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
    activeTab: 'retiros',
    events: [],
    eventsByAnimalId: new Map(),
    fallbackAnimals: [],
    isSaving: false,
    isDeleting: false,
    notice: '',
    error: '',

    // Sub-pestaña Jornada por lote
    jornadaLote: 'Todos',
    jornadaDraft: null,
    jornadaInitialSnapshot: '',
    jornadaDeselectedIds: new Set(),

    // Sub-pestaña Historial
    histFilterTipo: 'Todos',
    histFilterLote: 'Todos',
    histVisibleLimit: HISTORY_PAGE_SIZE,

    // Pestaña Sanidad y Manejo en hato-ficha
    fichaSession: 0,
    fichaAnimalId: null,
    fichaFormOpen: false,
    fichaEditingId: null,
    fichaDraft: null,
    fichaInitialSnapshot: '',
    fichaError: '',
    fichaNotice: ''
  };

  let delegatedOutletEl = null;
  let activeOutletClick = null;
  let activeOutletChange = null;
  let activeOutletInput = null;
  let activeOutletSubmit = null;
  let fichaPanelEl = null;
  let fichaPanelClick = null;
  let fichaPanelSubmit = null;
  let fichaPanelInput = null;
  let fichaPanelChange = null;
  let activeLoadPromise = null;

  /* ========================================================================
     Utilidades Puras de Fecha, Validación y Cálculo de Retiros
     ======================================================================== */

  function esc(val) {
    return host.escapeHTML(val);
  }

  function normalizeSearchText(str) {
    return String(str === null || typeof str === 'undefined' ? '' : str)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
  }

  function getValidTab(tabId) {
    return SANIDAD_TABS.some((t) => t.id === tabId) ? tabId : 'retiros';
  }

  function getTipoLabel(tipoId) {
    return TIPO_LABEL_MAP[tipoId] || 'Otro';
  }

  function getTodayLocalISO(nowDate = new Date()) {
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

  function addCalendarDays(isoDate, days) {
    const p = parseCalendarDateParts(isoDate);
    if (!p) return null;
    const delta = Number(days);
    if (!Number.isFinite(delta) || !Number.isInteger(delta)) return null;
    const dt = new Date(p.y, p.m - 1, p.d + delta, 12, 0, 0);
    if (Number.isNaN(dt.getTime())) return null;
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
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

  function parseRetiroDias(raw) {
    if (raw === null || typeof raw === 'undefined') return 0;
    if (typeof raw === 'number') {
      if (!Number.isFinite(raw) || !Number.isInteger(raw) || raw < 0 || raw > MAX_RETIRO_DIAS) {
        return null;
      }
      return raw;
    }
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (trimmed === '') return 0;
    if (!/^\d+$/.test(trimmed)) return null;
    const num = Number(trimmed);
    if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0 || num > MAX_RETIRO_DIAS) {
      return null;
    }
    return num;
  }

  function compareEventDesc(a, b) {
    const fa = String(a && a.fecha ? a.fecha : '');
    const fb = String(b && b.fecha ? b.fecha : '');
    if (fa !== fb) return fa > fb ? -1 : 1;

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

  function isWithdrawalLonger(candidate, current) {
    if (!current) return true;
    if (candidate.diasRestantes !== current.diasRestantes) {
      return candidate.diasRestantes > current.diasRestantes;
    }
    if (candidate.fechaAplicacion !== current.fechaAplicacion) {
      return candidate.fechaAplicacion > current.fechaAplicacion;
    }
    return String(candidate.updatedAt || '') > String(current.updatedAt || '');
  }

  function computeRecordWithdrawal(record, todayISO = getTodayLocalISO()) {
    if (!record || record.deleted === true) return null;
    const fecha = typeof record.fecha === 'string' ? record.fecha.trim() : '';
    if (!parseCalendarDateParts(fecha) || !parseCalendarDateParts(todayISO)) return null;

    const carneDias = parseRetiroDias(record.dias_retiro_carne);
    const lecheDias = parseRetiroDias(record.dias_retiro_leche);
    let carne = null;
    let leche = null;

    if (carneDias !== null && carneDias > 0) {
      const fechaLiberacion = addCalendarDays(fecha, carneDias);
      if (fechaLiberacion && todayISO < fechaLiberacion) {
        const diasRestantes = diffCalendarDays(todayISO, fechaLiberacion);
        if (diasRestantes !== null && diasRestantes >= 1) {
          carne = {
            diasRestantes,
            fechaLiberacion,
            diasRetiro: carneDias,
            producto: String(record.producto || '').trim(),
            fechaAplicacion: fecha,
            recordId: record.id || '',
            updatedAt: record.updated_at || ''
          };
        }
      }
    }

    if (lecheDias !== null && lecheDias > 0) {
      const fechaLiberacion = addCalendarDays(fecha, lecheDias);
      if (fechaLiberacion && todayISO < fechaLiberacion) {
        const diasRestantes = diffCalendarDays(todayISO, fechaLiberacion);
        if (diasRestantes !== null && diasRestantes >= 1) {
          leche = {
            diasRestantes,
            fechaLiberacion,
            diasRetiro: lecheDias,
            producto: String(record.producto || '').trim(),
            fechaAplicacion: fecha,
            recordId: record.id || '',
            updatedAt: record.updated_at || ''
          };
        }
      }
    }

    return { carne, leche };
  }

  function getAnimalWithdrawalStatus(records, animalId, todayISO = getTodayLocalISO()) {
    const list = Array.isArray(records) ? records : [];
    let carne = null;
    let leche = null;

    for (let i = 0; i < list.length; i += 1) {
      const rec = list[i];
      if (!rec || rec.deleted === true || rec.animal_id !== animalId) continue;
      const w = computeRecordWithdrawal(rec, todayISO);
      if (!w) continue;
      if (w.carne && isWithdrawalLonger(w.carne, carne)) {
        carne = w.carne;
      }
      if (w.leche && isWithdrawalLonger(w.leche, leche)) {
        leche = w.leche;
      }
    }

    const candidates = [];
    if (carne) candidates.push(carne.diasRestantes);
    if (leche) candidates.push(leche.diasRestantes);

    return {
      hasActive: candidates.length > 0,
      carne,
      leche,
      minDiasRestantes: candidates.length > 0 ? Math.min.apply(null, candidates) : null,
      maxDiasRestantes: candidates.length > 0 ? Math.max.apply(null, candidates) : null
    };
  }

  function compareChapeta(a, b) {
    const ca = String(a && a.chapeta ? a.chapeta : '');
    const cb = String(b && b.chapeta ? b.chapeta : '');
    const cmp = ca.localeCompare(cb, 'es-CO', { numeric: true, sensitivity: 'base' });
    if (cmp !== 0) return cmp;
    return String(a && a.nombre ? a.nombre : '').localeCompare(
      String(b && b.nombre ? b.nombre : ''),
      'es-CO',
      { sensitivity: 'base' }
    );
  }

  function computeActiveWithdrawals(records, animals, todayISO = getTodayLocalISO()) {
    const activeAnimalsById = new Map();
    const animalList = Array.isArray(animals) ? animals : [];
    for (let i = 0; i < animalList.length; i += 1) {
      const a = animalList[i];
      if (!a || a.deleted === true) continue;
      const estado = typeof a.estado === 'string' && a.estado.trim() ? a.estado.trim() : 'Activo';
      if (estado !== 'Activo') continue;
      if (a.id) activeAnimalsById.set(a.id, a);
    }

    const consolidated = new Map();
    const recList = Array.isArray(records) ? records : [];
    for (let i = 0; i < recList.length; i += 1) {
      const rec = recList[i];
      if (!rec || rec.deleted === true || !rec.animal_id) continue;
      const animal = activeAnimalsById.get(rec.animal_id);
      if (!animal) continue;

      const w = computeRecordWithdrawal(rec, todayISO);
      if (!w || (!w.carne && !w.leche)) continue;

      let entry = consolidated.get(rec.animal_id);
      if (!entry) {
        entry = {
          animal_id: rec.animal_id,
          animal,
          carne: null,
          leche: null,
          minDiasRestantes: Infinity,
          maxDiasRestantes: 0
        };
        consolidated.set(rec.animal_id, entry);
      }

      if (w.carne && isWithdrawalLonger(w.carne, entry.carne)) {
        entry.carne = w.carne;
      }
      if (w.leche && isWithdrawalLonger(w.leche, entry.leche)) {
        entry.leche = w.leche;
      }
    }

    const out = [];
    consolidated.forEach((entry) => {
      const days = [];
      if (entry.carne) days.push(entry.carne.diasRestantes);
      if (entry.leche) days.push(entry.leche.diasRestantes);
      if (days.length === 0) return;
      entry.minDiasRestantes = Math.min.apply(null, days);
      entry.maxDiasRestantes = Math.max.apply(null, days);
      out.push(entry);
    });

    out.sort((a, b) => {
      if (a.minDiasRestantes !== b.minDiasRestantes) return a.minDiasRestantes - b.minDiasRestantes;
      if (a.maxDiasRestantes !== b.maxDiasRestantes) return a.maxDiasRestantes - b.maxDiasRestantes;
      return compareChapeta(a.animal, b.animal);
    });

    return out;
  }

  function formatDiasRestantesLabel(dias) {
    return dias === 1 ? '1 día restante' : `${dias} días restantes`;
  }

  /* ========================================================================
     Caché Local e Integración con Hato e Inicio
     ======================================================================== */

  function rebuildIndex() {
    const map = new Map();
    for (let i = 0; i < state.events.length; i += 1) {
      const rec = state.events[i];
      if (!rec || rec.deleted === true || !rec.animal_id) continue;
      if (!map.has(rec.animal_id)) {
        map.set(rec.animal_id, []);
      }
      map.get(rec.animal_id).push(rec);
    }
    map.forEach((arr) => {
      arr.sort(compareEventDesc);
    });
    state.eventsByAnimalId = map;
  }

  function upsertEventsInMemory(savedList) {
    const items = Array.isArray(savedList) ? savedList : [savedList];
    items.forEach((rec) => {
      if (!rec || !rec.id) return;
      const idx = state.events.findIndex((x) => x && x.id === rec.id);
      if (rec.deleted === true) {
        if (idx >= 0) state.events.splice(idx, 1);
      } else if (idx >= 0) {
        state.events[idx] = rec;
      } else {
        state.events.push(rec);
      }
    });
    rebuildIndex();
  }

  async function reloadFromDB() {
    const tasks = [DB.getAll('manejo_sanidad')];
    const hasHato = Boolean(global.CG_HATO && typeof global.CG_HATO.getAnimals === 'function');
    if (!hasHato) {
      tasks.push(DB.getAll('animales'));
    }
    const results = await Promise.all(tasks);
    state.events = Array.isArray(results[0])
      ? results[0].filter((r) => r && r.deleted !== true)
      : [];
    if (!hasHato) {
      state.fallbackAnimals = Array.isArray(results[1]) ? results[1] : [];
    }
    rebuildIndex();
    state.loaded = true;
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

  function getAnimalsByIdMap() {
    const map = new Map();
    getAllAnimals().forEach((a) => {
      if (a && a.id) map.set(a.id, a);
    });
    return map;
  }

  function getActiveAnimals() {
    return getAllAnimals()
      .filter((a) => a && a.deleted !== true && (a.estado || 'Activo') === 'Activo')
      .slice()
      .sort(compareChapeta);
  }

  function getAvailableLotes(activeAnimals) {
    const seen = new Set();
    const out = [];
    const push = (raw) => {
      const clean = String(raw || '').trim();
      if (!clean) return;
      const key = normalizeSearchText(clean);
      if (seen.has(key)) return;
      seen.add(key);
      out.push(clean);
    };

    if (global.CG_HATO && typeof global.CG_HATO.getEffectiveLotes === 'function') {
      const hatoLotes = global.CG_HATO.getEffectiveLotes();
      if (Array.isArray(hatoLotes)) hatoLotes.forEach(push);
    }
    (activeAnimals || []).forEach((a) => {
      if (a && a.lote) push(a.lote);
    });
    return out;
  }

  function getInicioRetirosSummary(todayISO = getTodayLocalISO()) {
    const items = computeActiveWithdrawals(state.events, getAllAnimals(), todayISO);
    let carneCount = 0;
    let lecheCount = 0;
    items.forEach((it) => {
      if (it.carne) carneCount += 1;
      if (it.leche) lecheCount += 1;
    });
    return {
      totalAnimals: items.length,
      carneCount,
      lecheCount,
      items
    };
  }

  function openAnimalSanidadFicha(animalId) {
    if (!animalId) return;
    if (global.CG_HATO && typeof global.CG_HATO.setSelectedAnimalId === 'function') {
      global.CG_HATO.setSelectedAnimalId(animalId, 'hato-lista', { tab: 'sanidad' });
    }
    host.navigateToView('hato-ficha', {
      params: { animalId, returnView: 'hato-lista' }
    });
  }

  /* ========================================================================
     Borradores y Control de Cambios Sin Guardar
     ======================================================================== */

  function createEmptyEventDraft() {
    return {
      fecha: getTodayLocalISO(),
      tipo: 'vacunacion',
      producto: '',
      dosis: '',
      dias_retiro_carne: '0',
      dias_retiro_leche: '0',
      notas: ''
    };
  }

  function buildEventDraftSnapshot(draft) {
    if (!draft || typeof draft !== 'object') return '';
    return JSON.stringify({
      fecha: String(draft.fecha || ''),
      tipo: String(draft.tipo || ''),
      producto: String(draft.producto || ''),
      dosis: String(draft.dosis || ''),
      dias_retiro_carne: String(draft.dias_retiro_carne || ''),
      dias_retiro_leche: String(draft.dias_retiro_leche || ''),
      notas: String(draft.notas || '')
    });
  }

  function ensureJornadaDraft() {
    if (!state.jornadaDraft) {
      state.jornadaDraft = createEmptyEventDraft();
      state.jornadaInitialSnapshot = buildEventDraftSnapshot(state.jornadaDraft);
    }
  }

  function resetJornadaDraft() {
    state.jornadaDraft = createEmptyEventDraft();
    state.jornadaInitialSnapshot = buildEventDraftSnapshot(state.jornadaDraft);
    state.jornadaDeselectedIds = new Set();
    state.error = '';
  }

  function hasJornadaUnsavedChanges() {
    if (!state.jornadaDraft) return false;
    if (buildEventDraftSnapshot(state.jornadaDraft) !== state.jornadaInitialSnapshot) return true;
    if (state.jornadaDeselectedIds.size > 0) return true;
    return false;
  }

  function hasFichaUnsavedChanges() {
    if (!state.fichaFormOpen || !state.fichaDraft) return false;
    return buildEventDraftSnapshot(state.fichaDraft) !== state.fichaInitialSnapshot;
  }

  function discardFichaUnsavedChanges() {
    state.fichaFormOpen = false;
    state.fichaEditingId = null;
    state.fichaDraft = null;
    state.fichaInitialSnapshot = '';
    state.fichaError = '';
  }

  function resetFichaState() {
    state.fichaSession += 1;
    unbindFichaPanelListeners();
    discardFichaUnsavedChanges();
    state.fichaAnimalId = null;
    state.fichaNotice = '';
  }

  function hasUnsavedChanges() {
    if (state.activeView === 'manejo-sanidad' && state.activeTab === 'jornada') {
      return hasJornadaUnsavedChanges();
    }
    return false;
  }

  function discardUnsavedChanges() {
    resetJornadaDraft();
    state.notice = '';
  }

  /* ========================================================================
     Vista Principal "Sanidad" con 3 Sub-pestañas Internas
     ======================================================================== */

  function getAnimalsForJornadaLote(activeAnimals) {
    const loteFilter = state.jornadaLote || 'Todos';
    const loteFilterKey = (loteFilter !== 'Todos' && loteFilter !== SIN_LOTE_FILTER_TOKEN)
      ? normalizeSearchText(loteFilter)
      : '';
    return (activeAnimals || []).filter((a) => {
      const animalLote = String(a.lote || '').trim();
      if (loteFilter === SIN_LOTE_FILTER_TOKEN) return animalLote === '';
      if (loteFilter !== 'Todos') return normalizeSearchText(animalLote) === loteFilterKey;
      return true;
    });
  }

  function getSelectedJornadaAnimals(activeAnimals) {
    return getAnimalsForJornadaLote(activeAnimals).filter((a) => !state.jornadaDeselectedIds.has(a.id));
  }

  function renderRetiroPillsHTML(entry) {
    const parts = [];
    if (entry.carne) {
      parts.push(`
        <div class="sanidad-retiro-row">
          <span class="repro-pill repro-pill--danger">Carne · ${esc(formatDiasRestantesLabel(entry.carne.diasRestantes))}</span>
          <span class="sanidad-retiro-detail">${esc(entry.carne.producto || 'Tratamiento')} · Libera ${esc(formatDateDisplay(entry.carne.fechaLiberacion))}</span>
        </div>
      `);
    }
    if (entry.leche) {
      parts.push(`
        <div class="sanidad-retiro-row">
          <span class="repro-pill repro-pill--warn">Leche · ${esc(formatDiasRestantesLabel(entry.leche.diasRestantes))}</span>
          <span class="sanidad-retiro-detail">${esc(entry.leche.producto || 'Tratamiento')} · Libera ${esc(formatDateDisplay(entry.leche.fechaLiberacion))}</span>
        </div>
      `);
    }
    return parts.join('');
  }

  function renderRetirosTabHTML() {
    const todayISO = getTodayLocalISO();
    const summary = getInicioRetirosSummary(todayISO);

    if (summary.totalAnimals === 0) {
      return `
        <div class="field-card empty-state">
          <h2 class="empty-state__title">Sin retiros sanitarios activos hoy</h2>
          <p class="empty-state__desc">Ningún animal activo tiene días de retiro vigentes en carne o leche (${esc(formatDateDisplay(todayISO))}).</p>
          <div class="btn-row" style="justify-content:center;">
            <button type="button" class="btn btn--primary btn--sm" data-sanidad-tab="jornada">Registrar jornada por lote</button>
          </div>
        </div>
      `;
    }

    const cardsHTML = summary.items.map((entry) => {
      const a = entry.animal;
      const meta = [a.categoria || 'Bovino', a.lote || 'Sin lote'].join(' · ');
      return `
        <button type="button" class="sanidad-retiro-card" data-open-sanidad-ficha="${esc(a.id)}">
          <div class="sanidad-retiro-card__head">
            <div class="sanidad-retiro-card__id">
              <strong>#${esc(a.chapeta)}</strong>
              ${a.nombre ? `<span>${esc(a.nombre)}</span>` : ''}
            </div>
            <span class="sanidad-retiro-card__arrow" aria-hidden="true">›</span>
          </div>
          <span class="sanidad-retiro-card__meta">${esc(meta)}</span>
          <div class="sanidad-retiro-card__pills">
            ${renderRetiroPillsHTML(entry)}
          </div>
        </button>
      `;
    }).join('');

    return `
      <div class="field-card sanidad-summary-card">
        <div class="sanidad-summary-stats">
          <div class="informes-metric-tile informes-metric-tile--total">
            <span class="informes-metric-tile__num">${summary.totalAnimals}</span>
            <span class="informes-metric-tile__label">${summary.totalAnimals === 1 ? 'En retiro' : 'En retiro'}</span>
          </div>
          <div class="informes-metric-tile">
            <span class="informes-metric-tile__num">${summary.carneCount}</span>
            <span class="informes-metric-tile__label">Carne</span>
          </div>
          <div class="informes-metric-tile">
            <span class="informes-metric-tile__num">${summary.lecheCount}</span>
            <span class="informes-metric-tile__label">Leche</span>
          </div>
        </div>
        <p class="form-hint" style="margin:8px 0 0;">Ordenados por urgencia (menos días restantes primero). Toque un animal para abrir su ficha.</p>
      </div>

      <div class="sanidad-list">
        ${cardsHTML}
      </div>
    `;
  }

  function renderJornadaTabHTML() {
    ensureJornadaDraft();
    const todayISO = getTodayLocalISO();
    const draft = state.jornadaDraft;
    const activeAnimals = getActiveAnimals();
    const lotes = getAvailableLotes(activeAnimals);
    const hasSinLote = activeAnimals.some((a) => !String(a.lote || '').trim());
    const loteAnimals = getAnimalsForJornadaLote(activeAnimals);
    const selectedCount = loteAnimals.filter((a) => !state.jornadaDeselectedIds.has(a.id)).length;

    const tipoOptions = TIPOS_SANIDAD.map((t) => (
      `<option value="${esc(t.id)}"${draft.tipo === t.id ? ' selected' : ''}>${esc(t.label)}</option>`
    )).join('');

    const jornadaLoteKey = (state.jornadaLote !== 'Todos' && state.jornadaLote !== SIN_LOTE_FILTER_TOKEN)
      ? normalizeSearchText(state.jornadaLote)
      : '';
    const loteOptions = [
      `<option value="Todos"${state.jornadaLote === 'Todos' ? ' selected' : ''}>Todos los lotes</option>`,
      ...lotes.map((l) => `<option value="${esc(l)}"${jornadaLoteKey && normalizeSearchText(l) === jornadaLoteKey ? ' selected' : ''}>${esc(l)}</option>`),
      (hasSinLote || state.jornadaLote === SIN_LOTE_FILTER_TOKEN)
        ? `<option value="${esc(SIN_LOTE_FILTER_TOKEN)}"${state.jornadaLote === SIN_LOTE_FILTER_TOKEN ? ' selected' : ''}>Sin lote asignado</option>`
        : ''
    ].filter(Boolean).join('');

    const checklistHTML = loteAnimals.length === 0
      ? `<p class="form-hint" style="margin:8px 0 0;">No hay animales activos en este lote.</p>`
      : loteAnimals.map((a) => {
        const checked = !state.jornadaDeselectedIds.has(a.id);
        const meta = [a.categoria || 'Bovino', a.lote || 'Sin lote'].join(' · ');
        return `
          <label class="sanidad-check-row${checked ? ' is-checked' : ''}">
            <input
              type="checkbox"
              class="sanidad-check-row__box"
              data-jornada-animal="${esc(a.id)}"
              ${checked ? ' checked' : ''}
            >
            <span class="sanidad-check-row__info">
              <strong>#${esc(a.chapeta)}${a.nombre ? ` · ${esc(a.nombre)}` : ''}</strong>
              <span>${esc(meta)}</span>
            </span>
          </label>
        `;
      }).join('');

    return `
      <form id="sanidad-jornada-form" class="field-card" novalidate>
        <h2 class="field-card__title">Jornada sanitaria por lote</h2>
        <p class="field-card__subtitle" style="margin-bottom:12px;">Se guarda un registro individual por cada animal marcado en una sola transacción atómica.</p>

        <div class="form-grid form-grid--two">
          <div class="form-field">
            <label class="form-label" for="sj-fecha">Fecha de aplicación</label>
            <input type="date" id="sj-fecha" name="fecha" class="form-input" max="${esc(todayISO)}" value="${esc(draft.fecha)}" required>
          </div>
          <div class="form-field">
            <label class="form-label" for="sj-tipo">Tipo</label>
            <select id="sj-tipo" name="tipo" class="form-input form-select">
              ${tipoOptions}
            </select>
          </div>
        </div>

        <div class="form-grid form-grid--two" style="margin-top:10px;">
          <div class="form-field">
            <label class="form-label" for="sj-producto">Producto</label>
            <input type="text" id="sj-producto" name="producto" class="form-input" maxlength="100" placeholder="Ej. Ivermectina 1%, Aftosa..." value="${esc(draft.producto)}" required>
          </div>
          <div class="form-field">
            <label class="form-label" for="sj-dosis">Dosis (opcional)</label>
            <input type="text" id="sj-dosis" name="dosis" class="form-input" maxlength="40" placeholder="Ej. 2 ml, 5 cc" value="${esc(draft.dosis)}">
          </div>
        </div>

        <div class="form-grid form-grid--two" style="margin-top:10px;">
          <div class="form-field">
            <label class="form-label" for="sj-retiro-carne">Días retiro carne</label>
            <input type="text" id="sj-retiro-carne" name="dias_retiro_carne" class="form-input" inputmode="numeric" autocomplete="off" placeholder="0" value="${esc(draft.dias_retiro_carne)}">
          </div>
          <div class="form-field">
            <label class="form-label" for="sj-retiro-leche">Días retiro leche</label>
            <input type="text" id="sj-retiro-leche" name="dias_retiro_leche" class="form-input" inputmode="numeric" autocomplete="off" placeholder="0" value="${esc(draft.dias_retiro_leche)}">
          </div>
        </div>

        <div class="form-field" style="margin-top:10px;">
          <label class="form-label" for="sj-notas">Notas (opcional)</label>
          <input type="text" id="sj-notas" name="notas" class="form-input" maxlength="200" placeholder="Observaciones de la jornada" value="${esc(draft.notas)}">
        </div>

        <div class="ficha-subsection" style="margin-top:16px;">
          <div class="ficha-subsection__head">
            <h3 class="ficha-subsection__title">Animales a aplicar</h3>
            <span id="sj-selected-count" class="sanidad-selected-pill">${selectedCount} de ${loteAnimals.length} seleccionados</span>
          </div>

          <div class="form-field" style="margin-top:8px;">
            <label class="form-label" for="sj-lote">Lote</label>
            <select id="sj-lote" class="form-input form-select">
              ${loteOptions}
            </select>
          </div>

          <div class="btn-row" style="margin-top:8px;">
            <button type="button" class="btn btn--secondary btn--sm" data-action="sj-select-all">Marcar todos</button>
            <button type="button" class="btn btn--secondary btn--sm" data-action="sj-select-none">Desmarcar todos</button>
          </div>

          <div id="sj-checklist" class="sanidad-checklist">
            ${checklistHTML}
          </div>
        </div>

        <div class="btn-row" style="margin-top:14px;">
          <button type="submit" id="btn-sj-submit" class="btn btn--primary btn--full"${selectedCount === 0 || state.isSaving ? ' disabled' : ''}>
            ${state.isSaving ? 'Guardando jornada…' : `Guardar jornada (${selectedCount} ${selectedCount === 1 ? 'animal' : 'animales'})`}
          </button>
        </div>
      </form>
    `;
  }

  function renderHistorialTabHTML() {
    const todayISO = getTodayLocalISO();
    const animalsById = getAnimalsByIdMap();
    const activeAnimals = getActiveAnimals();
    const lotesSeen = new Set();
    const lotes = [];
    const pushHistorialLote = (raw) => {
      const clean = String(raw || '').trim();
      if (!clean) return;
      const key = normalizeSearchText(clean);
      if (lotesSeen.has(key)) return;
      lotesSeen.add(key);
      lotes.push(clean);
    };
    getAvailableLotes(activeAnimals).forEach(pushHistorialLote);
    state.events.forEach((ev) => {
      const a = animalsById.get(ev.animal_id);
      const eff = String(ev.lote_aplicacion || (a && a.lote) || '').trim();
      if (eff) pushHistorialLote(eff);
    });

    const hasSinLote = state.events.some((ev) => {
      const a = animalsById.get(ev.animal_id);
      const eff = String(ev.lote_aplicacion || (a && a.lote) || '').trim();
      return eff === '';
    });

    const histLoteFilterKey = (state.histFilterLote !== 'Todos' && state.histFilterLote !== SIN_LOTE_FILTER_TOKEN)
      ? normalizeSearchText(state.histFilterLote)
      : '';

    const filtered = state.events.filter((ev) => {
      if (state.histFilterTipo !== 'Todos' && ev.tipo !== state.histFilterTipo) return false;
      const a = animalsById.get(ev.animal_id);
      const effLote = String(ev.lote_aplicacion || (a && a.lote) || '').trim();
      if (state.histFilterLote === SIN_LOTE_FILTER_TOKEN) {
        if (effLote !== '') return false;
      } else if (state.histFilterLote !== 'Todos') {
        if (normalizeSearchText(effLote) !== histLoteFilterKey) return false;
      }
      return true;
    }).slice().sort(compareEventDesc);

    const visible = filtered.slice(0, state.histVisibleLimit);
    const hasMore = filtered.length > visible.length;

    const tipoOptions = [
      `<option value="Todos"${state.histFilterTipo === 'Todos' ? ' selected' : ''}>Todos los tipos</option>`,
      ...TIPOS_SANIDAD.map((t) => `<option value="${esc(t.id)}"${state.histFilterTipo === t.id ? ' selected' : ''}>${esc(t.label)}</option>`)
    ].join('');

    const loteOptions = [
      `<option value="Todos"${state.histFilterLote === 'Todos' ? ' selected' : ''}>Todos los lotes</option>`,
      ...lotes.map((l) => `<option value="${esc(l)}"${histLoteFilterKey && normalizeSearchText(l) === histLoteFilterKey ? ' selected' : ''}>${esc(l)}</option>`),
      (hasSinLote || state.histFilterLote === SIN_LOTE_FILTER_TOKEN)
        ? `<option value="${esc(SIN_LOTE_FILTER_TOKEN)}"${state.histFilterLote === SIN_LOTE_FILTER_TOKEN ? ' selected' : ''}>Sin lote asignado</option>`
        : ''
    ].filter(Boolean).join('');

    const listHTML = visible.length === 0
      ? `<div class="field-card empty-state-inline"><p class="empty-state__desc" style="margin:0;">Sin eventos sanitarios para los filtros seleccionados.</p></div>`
      : visible.map((ev) => {
        const animal = animalsById.get(ev.animal_id) || null;
        const chapetaLabel = animal ? `#${animal.chapeta}${animal.nombre ? ` · ${animal.nombre}` : ''}` : 'Animal no encontrado';
        const effLote = String(ev.lote_aplicacion || (animal && animal.lote) || '').trim();
        const w = computeRecordWithdrawal(ev, todayISO);
        const retiroBadges = [];
        if (w && w.carne) {
          retiroBadges.push(`<span class="repro-pill repro-pill--danger">Carne: ${esc(formatDiasRestantesLabel(w.carne.diasRestantes))}</span>`);
        } else if (Number(ev.dias_retiro_carne) > 0) {
          retiroBadges.push(`<span class="repro-pill repro-pill--muted">Carne: ${Number(ev.dias_retiro_carne)} d (liberado)</span>`);
        }
        if (w && w.leche) {
          retiroBadges.push(`<span class="repro-pill repro-pill--warn">Leche: ${esc(formatDiasRestantesLabel(w.leche.diasRestantes))}</span>`);
        } else if (Number(ev.dias_retiro_leche) > 0) {
          retiroBadges.push(`<span class="repro-pill repro-pill--muted">Leche: ${Number(ev.dias_retiro_leche)} d (liberado)</span>`);
        }

        return `
          <article class="field-card sanidad-event-card">
            <div class="sanidad-event-card__head">
              <div>
                <div class="sanidad-event-card__top">
                  <span class="meta-pill meta-pill--cat">${esc(getTipoLabel(ev.tipo))}</span>
                  <strong>${esc(ev.producto || 'Sin producto')}</strong>
                  ${ev.dosis ? `<span class="meta-pill">${esc(ev.dosis)}</span>` : ''}
                </div>
                <div class="sanidad-event-card__meta">
                  <span>${esc(formatDateDisplay(ev.fecha))}</span>
                  ·
                  ${animal
                    ? `<button type="button" class="btn-link" data-open-sanidad-ficha="${esc(animal.id)}">${esc(chapetaLabel)}</button>`
                    : `<span>${esc(chapetaLabel)}</span>`}
                  ${effLote ? ` · <span>${esc(effLote)}</span>` : ''}
                  ${ev.evento_lote_id ? ` · <span class="sanidad-batch-tag">Jornada lote</span>` : ''}
                </div>
              </div>
              <button type="button" class="btn btn--danger-outline btn--sm no-print" data-action="delete-sanidad-event" data-event-id="${esc(ev.id)}"${state.isDeleting ? ' disabled' : ''}>Eliminar</button>
            </div>
            ${retiroBadges.length > 0 ? `<div class="sanidad-event-card__badges">${retiroBadges.join('')}</div>` : ''}
            ${ev.notas ? `<p class="sanidad-event-card__notes">${esc(ev.notas)}</p>` : ''}
          </article>
        `;
      }).join('');

    return `
      <section class="field-card sanidad-filters-card">
        <div class="form-grid form-grid--two">
          <div class="form-field">
            <label class="form-label" for="sh-filter-tipo">Tipo</label>
            <select id="sh-filter-tipo" class="form-input form-select">${tipoOptions}</select>
          </div>
          <div class="form-field">
            <label class="form-label" for="sh-filter-lote">Lote</label>
            <select id="sh-filter-lote" class="form-input form-select">${loteOptions}</select>
          </div>
        </div>
        <p class="form-hint" style="margin:8px 0 0;">Mostrando ${visible.length} de ${filtered.length} ${filtered.length === 1 ? 'registro' : 'registros'}.</p>
      </section>

      <div class="sanidad-list">
        ${listHTML}
      </div>

      ${hasMore ? `
        <div class="btn-row" style="justify-content:center;margin-top:12px;">
          <button type="button" class="btn btn--secondary btn--sm" data-action="sh-load-more">Mostrar más registros</button>
        </div>
      ` : ''}
    `;
  }

  function renderMainSanidadView() {
    const activeTab = getValidTab(state.activeTab);
    const activeCount = getInicioRetirosSummary().totalAnimals;

    const tabsHTML = SANIDAD_TABS.map((t) => {
      const isActive = t.id === activeTab;
      const badge = t.id === 'retiros' && activeCount > 0
        ? ` <span class="sanidad-tab-count">${activeCount}</span>`
        : '';
      return `
        <button
          type="button"
          class="ficha-tab${isActive ? ' is-active' : ''}"
          role="tab"
          aria-selected="${isActive ? 'true' : 'false'}"
          data-sanidad-tab="${esc(t.id)}"
        >
          <span>${esc(t.label)}${badge}</span>
        </button>
      `;
    }).join('');

    let bodyHTML = '';
    if (activeTab === 'retiros') {
      bodyHTML = renderRetirosTabHTML();
    } else if (activeTab === 'jornada') {
      bodyHTML = renderJornadaTabHTML();
    } else {
      bodyHTML = renderHistorialTabHTML();
    }

    return `
      <header class="view-header">
        <span class="view-header__kicker">Manejo y Sanidad</span>
        <h1 class="view-header__title">Sanidad y Manejo</h1>
        <p class="view-header__desc">Control de retiros vigentes en carne y leche, jornadas por lote e historial sanitario.</p>
      </header>

      <div class="ficha-tabs-wrap sanidad-tabs-wrap no-print">
        <div class="ficha-tabs" role="tablist" aria-label="Secciones de sanidad">
          ${tabsHTML}
        </div>
      </div>

      ${state.notice ? `<div class="status-banner status-banner--ok" role="status" style="margin-top:0;margin-bottom:12px;">${esc(state.notice)}</div>` : ''}
      ${state.error ? `<div class="status-banner status-banner--error" role="alert" style="margin-top:0;margin-bottom:12px;">${esc(state.error)}</div>` : ''}

      <section id="sanidad-tab-panel" role="tabpanel" aria-live="polite">
        ${bodyHTML}
      </section>
    `;
  }

  function setActiveTab(tabId) {
    state.activeTab = getValidTab(tabId);
    state.error = '';
    state.notice = '';
    if (state.activeTab === 'jornada') {
      ensureJornadaDraft();
    }
  }

  function requestTabChange(tabId, options = {}) {
    const nextTab = getValidTab(tabId);
    if (state.activeTab === nextTab) return;

    const applySwitch = () => {
      if (state.activeTab === 'jornada') {
        resetJornadaDraft();
      }
      state.activeTab = nextTab;
      state.error = '';
      state.notice = '';
      if (nextTab === 'jornada') {
        ensureJornadaDraft();
      }
      host.rerenderCurrentView(true);
    };

    if (state.activeTab === 'jornada' && hasJornadaUnsavedChanges()) {
      host.openConfirmModal({
        pushHistory: true,
        reuseCurrentOverlaySlot: Boolean(options && options.reuseCurrentOverlaySlot),
        unwindBeforeLeave: true,
        title: 'Cambios sin guardar',
        message: 'Tiene una jornada sanitaria en edición. ¿Desea salir y descartarla?',
        stayLabel: 'Seguir editando',
        leaveLabel: 'Descartar',
        onLeave: applySwitch
      });
      return;
    }

    applySwitch();
  }

  function syncJornadaDraftFromForm(formEl) {
    if (!formEl) return;
    ensureJornadaDraft();
    const f = formEl.querySelector('#sj-fecha');
    const t = formEl.querySelector('#sj-tipo');
    const p = formEl.querySelector('#sj-producto');
    const d = formEl.querySelector('#sj-dosis');
    const rc = formEl.querySelector('#sj-retiro-carne');
    const rl = formEl.querySelector('#sj-retiro-leche');
    const n = formEl.querySelector('#sj-notas');
    if (f) state.jornadaDraft.fecha = f.value;
    if (t) state.jornadaDraft.tipo = t.value;
    if (p) state.jornadaDraft.producto = p.value;
    if (d) state.jornadaDraft.dosis = d.value;
    if (rc) state.jornadaDraft.dias_retiro_carne = rc.value;
    if (rl) state.jornadaDraft.dias_retiro_leche = rl.value;
    if (n) state.jornadaDraft.notas = n.value;
  }

  function updateJornadaSelectionUI() {
    const activeAnimals = getActiveAnimals();
    const loteAnimals = getAnimalsForJornadaLote(activeAnimals);
    const selectedCount = loteAnimals.filter((a) => !state.jornadaDeselectedIds.has(a.id)).length;
    const countEl = document.getElementById('sj-selected-count');
    const submitBtn = document.getElementById('btn-sj-submit');

    if (countEl) {
      countEl.textContent = `${selectedCount} de ${loteAnimals.length} seleccionados`;
    }
    if (submitBtn) {
      submitBtn.disabled = selectedCount === 0 || state.isSaving;
      submitBtn.textContent = state.isSaving
        ? 'Guardando jornada…'
        : `Guardar jornada (${selectedCount} ${selectedCount === 1 ? 'animal' : 'animales'})`;
    }
  }

  async function handleJornadaSubmit(formEl) {
    if (state.isSaving) return;
    syncJornadaDraftFromForm(formEl);
    state.error = '';
    state.notice = '';

    const todayISO = getTodayLocalISO();
    const draft = state.jornadaDraft;
    const fecha = String(draft.fecha || '').trim();
    const tipo = TIPO_LABEL_MAP[draft.tipo] ? draft.tipo : 'otro';
    const producto = String(draft.producto || '').trim();
    const dosis = String(draft.dosis || '').trim();
    const rcInput = formEl && typeof formEl.querySelector === 'function'
      ? formEl.querySelector('#sj-retiro-carne')
      : null;
    const rlInput = formEl && typeof formEl.querySelector === 'function'
      ? formEl.querySelector('#sj-retiro-leche')
      : null;
    const hasBadRetiroInput = Boolean(
      (rcInput && rcInput.validity && rcInput.validity.badInput) ||
      (rlInput && rlInput.validity && rlInput.validity.badInput)
    );
    const retiroCarne = parseRetiroDias(draft.dias_retiro_carne);
    const retiroLeche = parseRetiroDias(draft.dias_retiro_leche);
    const notas = String(draft.notas || '').trim();

    if (!parseCalendarDateParts(fecha)) {
      state.error = 'Ingrese una fecha válida (AAAA-MM-DD).';
      host.rerenderCurrentView(false);
      return;
    }
    if (fecha > todayISO) {
      state.error = `La fecha no puede ser futura (máximo hoy: ${formatDateDisplay(todayISO)}).`;
      host.rerenderCurrentView(false);
      return;
    }
    if (!producto) {
      state.error = 'El nombre del producto es obligatorio.';
      host.rerenderCurrentView(false);
      return;
    }
    if (hasBadRetiroInput || retiroCarne === null || retiroLeche === null) {
      state.error = `Los días de retiro deben ser números enteros entre 0 y ${MAX_RETIRO_DIAS} (sin signos, decimales ni letras).`;
      host.rerenderCurrentView(false);
      return;
    }

    const selectedAnimals = getSelectedJornadaAnimals(getActiveAnimals());
    if (selectedAnimals.length === 0) {
      state.error = 'Seleccione al menos un animal para aplicar la jornada.';
      host.rerenderCurrentView(false);
      return;
    }

    const eventoLoteId = DB.generateUUIDv4();
    const loteAplicacion = (state.jornadaLote === 'Todos' || state.jornadaLote === SIN_LOTE_FILTER_TOKEN)
      ? ''
      : state.jornadaLote;

    const records = selectedAnimals.map((animal) => ({
      tipo,
      animal_id: animal.id,
      lote_aplicacion: loteAplicacion || String(animal.lote || '').trim(),
      evento_lote_id: eventoLoteId,
      fecha,
      producto,
      dosis,
      dias_retiro_carne: retiroCarne,
      dias_retiro_leche: retiroLeche,
      notas
    }));

    state.isSaving = true;
    updateJornadaSelectionUI();
    try {
      const saved = await DB.putMany('manejo_sanidad', records);
      upsertEventsInMemory(saved);
      resetJornadaDraft();
      state.notice = `Jornada guardada para ${saved.length} ${saved.length === 1 ? 'animal' : 'animales'}.`;
      await host.refreshStats();
      host.showToast(`Jornada registrada (${saved.length}).`);
      host.rerenderCurrentView(true);
    } catch (err) {
      state.error = err && err.message ? err.message : 'No se pudo guardar la jornada sanitaria.';
      host.reportError(err, 'Error guardando jornada sanitaria');
      host.rerenderCurrentView(false);
    } finally {
      state.isSaving = false;
      updateJornadaSelectionUI();
    }
  }

  async function deleteSanidadEventFromList(eventId) {
    if (state.isDeleting || !eventId) return;
    state.isDeleting = true;
    try {
      const deletedRec = await DB.softDelete('manejo_sanidad', eventId);
      if (deletedRec) {
        upsertEventsInMemory(deletedRec);
      }
      state.notice = 'Registro sanitario eliminado.';
      await host.refreshStats();
      host.showToast('Registro eliminado.');
      state.isDeleting = false;
      host.rerenderCurrentView(false);
    } catch (err) {
      state.error = err && err.message ? err.message : 'No se pudo eliminar el registro.';
      host.reportError(err, 'Error eliminando evento sanitario');
      state.isDeleting = false;
      host.rerenderCurrentView(false);
    } finally {
      state.isDeleting = false;
    }
  }

  /* ========================================================================
     Pestaña "Sanidad y Manejo" en Ficha del Animal
     ======================================================================== */

  function renderFichaSanidadFormHTML(animal) {
    const todayISO = getTodayLocalISO();
    const draft = state.fichaDraft || createEmptyEventDraft();
    const isEdit = Boolean(state.fichaEditingId);

    const tipoOptions = TIPOS_SANIDAD.map((t) => (
      `<option value="${esc(t.id)}"${draft.tipo === t.id ? ' selected' : ''}>${esc(t.label)}</option>`
    )).join('');

    return `
      <form id="ficha-sanidad-form" class="inline-panel sanidad-ficha-form" novalidate>
        <h3 class="inline-panel__title">${isEdit ? 'Editar evento sanitario' : `Registrar evento para #${esc(animal.chapeta)}`}</h3>
        ${state.fichaError ? `<div class="status-banner status-banner--error" role="alert" style="margin:0 0 10px;">${esc(state.fichaError)}</div>` : ''}

        <div class="form-grid form-grid--two">
          <div class="form-field">
            <label class="form-label" for="fs-fecha">Fecha</label>
            <input type="date" id="fs-fecha" name="fecha" class="form-input" max="${esc(todayISO)}" value="${esc(draft.fecha)}" required>
          </div>
          <div class="form-field">
            <label class="form-label" for="fs-tipo">Tipo</label>
            <select id="fs-tipo" name="tipo" class="form-input form-select">
              ${tipoOptions}
            </select>
          </div>
        </div>

        <div class="form-grid form-grid--two" style="margin-top:8px;">
          <div class="form-field">
            <label class="form-label" for="fs-producto">Producto</label>
            <input type="text" id="fs-producto" name="producto" class="form-input" maxlength="100" placeholder="Ej. Aftosa, Oxitetraciclina..." value="${esc(draft.producto)}" required>
          </div>
          <div class="form-field">
            <label class="form-label" for="fs-dosis">Dosis (opcional)</label>
            <input type="text" id="fs-dosis" name="dosis" class="form-input" maxlength="40" placeholder="Ej. 2 ml, 5 cc" value="${esc(draft.dosis)}">
          </div>
        </div>

        <div class="form-grid form-grid--two" style="margin-top:8px;">
          <div class="form-field">
            <label class="form-label" for="fs-retiro-carne">Días retiro carne</label>
            <input type="text" id="fs-retiro-carne" name="dias_retiro_carne" class="form-input" inputmode="numeric" autocomplete="off" placeholder="0" value="${esc(draft.dias_retiro_carne)}">
          </div>
          <div class="form-field">
            <label class="form-label" for="fs-retiro-leche">Días retiro leche</label>
            <input type="text" id="fs-retiro-leche" name="dias_retiro_leche" class="form-input" inputmode="numeric" autocomplete="off" placeholder="0" value="${esc(draft.dias_retiro_leche)}">
          </div>
        </div>

        <div class="form-field" style="margin-top:8px;">
          <label class="form-label" for="fs-notas">Notas (opcional)</label>
          <input type="text" id="fs-notas" name="notas" class="form-input" maxlength="200" placeholder="Observaciones" value="${esc(draft.notas)}">
        </div>

        <div class="btn-row">
          <button type="submit" id="btn-fs-submit" class="btn btn--primary btn--sm"${state.isSaving ? ' disabled' : ''}>
            ${state.isSaving ? 'Guardando…' : (isEdit ? 'Guardar cambios' : 'Guardar evento')}
          </button>
          <button type="button" class="btn btn--secondary btn--sm" data-action="close-ficha-sanidad-form"${state.isSaving ? ' disabled' : ''}>Cancelar</button>
        </div>
      </form>
    `;
  }

  function isFichaSanidadSessionValid(expectedSession, expectedAnimalId) {
    if (state.fichaSession !== expectedSession) return false;
    if (!expectedAnimalId || state.fichaAnimalId !== expectedAnimalId) return false;
    const panel = typeof document !== 'undefined' ? document.getElementById('ficha-tab-panel') : null;
    if (!panel || panel.isConnected === false) return false;
    if (fichaPanelEl && fichaPanelEl !== panel) return false;
    if (typeof panel.querySelector === 'function') {
      const card = panel.querySelector('.sanidad-ficha-card');
      if (!card) return false;
      if (typeof card.getAttribute === 'function') {
        const mountedId = card.getAttribute('data-ficha-animal-id');
        if (mountedId && mountedId !== expectedAnimalId) return false;
      }
    }
    return true;
  }

  function renderAnimalSanidadHTML(animal) {
    if (!animal || !animal.id) return '';
    if (state.fichaAnimalId !== animal.id) {
      state.fichaSession += 1;
      discardFichaUnsavedChanges();
      state.fichaAnimalId = animal.id;
      state.fichaNotice = '';
    }

    if (!state.loaded) {
      const reqSession = state.fichaSession;
      const targetAnimalId = animal.id;
      ensureLoaded().then(() => {
        if (isFichaSanidadSessionValid(reqSession, targetAnimalId)) {
          refreshFichaSanidadPanel(animal);
        }
      }).catch((err) => host.reportError(err, 'Error cargando sanidad del animal'));
      return `
        <div class="field-card ficha-detail-panel sanidad-ficha-card" data-ficha-panel="sanidad" data-ficha-animal-id="${esc(animal.id)}">
          <p class="form-hint" style="margin:0;">Cargando historial sanitario…</p>
        </div>
      `;
    }

    const todayISO = getTodayLocalISO();
    const records = (state.eventsByAnimalId.get(animal.id) || []).slice().sort(compareEventDesc);
    const status = getAnimalWithdrawalStatus(records, animal.id, todayISO);

    const bannerLines = [];
    if (status.carne) {
      bannerLines.push(`<div><strong>Carne:</strong> ${esc(formatDiasRestantesLabel(status.carne.diasRestantes))} · Libera el <strong>${esc(formatDateDisplay(status.carne.fechaLiberacion))}</strong> (${esc(status.carne.producto || 'Tratamiento')})</div>`);
    }
    if (status.leche) {
      bannerLines.push(`<div><strong>Leche:</strong> ${esc(formatDiasRestantesLabel(status.leche.diasRestantes))} · Libera el <strong>${esc(formatDateDisplay(status.leche.fechaLiberacion))}</strong> (${esc(status.leche.producto || 'Tratamiento')})</div>`);
    }

    const bannerHTML = status.hasActive ? `
      <div class="sanidad-withdrawal-banner" role="alert">
        <div class="sanidad-withdrawal-banner__title">Retiro sanitario activo hoy</div>
        <div class="sanidad-withdrawal-banner__body">${bannerLines.join('')}</div>
      </div>
    ` : '';

    const historyHTML = records.length === 0
      ? `<p class="form-hint" style="margin:8px 0 0;">Sin eventos sanitarios registrados para <strong>#${esc(animal.chapeta)}</strong>.</p>`
      : `
        <ul class="sanidad-history-list">
          ${records.map((ev) => {
            const w = computeRecordWithdrawal(ev, todayISO);
            const badges = [];
            if (w && w.carne) {
              badges.push(`<span class="repro-pill repro-pill--danger">Carne · ${esc(formatDiasRestantesLabel(w.carne.diasRestantes))} (${esc(formatDateDisplay(w.carne.fechaLiberacion))})</span>`);
            } else if (Number(ev.dias_retiro_carne) > 0) {
              badges.push(`<span class="repro-pill repro-pill--muted">Carne: ${Number(ev.dias_retiro_carne)} d (liberado)</span>`);
            }
            if (w && w.leche) {
              badges.push(`<span class="repro-pill repro-pill--warn">Leche · ${esc(formatDiasRestantesLabel(w.leche.diasRestantes))} (${esc(formatDateDisplay(w.leche.fechaLiberacion))})</span>`);
            } else if (Number(ev.dias_retiro_leche) > 0) {
              badges.push(`<span class="repro-pill repro-pill--muted">Leche: ${Number(ev.dias_retiro_leche)} d (liberado)</span>`);
            }

            return `
              <li class="sanidad-history-item">
                <div class="sanidad-history-item__head">
                  <div class="sanidad-history-item__title">
                    <span class="meta-pill meta-pill--cat">${esc(getTipoLabel(ev.tipo))}</span>
                    <strong>${esc(ev.producto || 'Sin producto')}</strong>
                    ${ev.dosis ? `<span class="meta-pill">${esc(ev.dosis)}</span>` : ''}
                  </div>
                  <span class="sanidad-history-item__date">${esc(formatDateDisplay(ev.fecha))}</span>
                </div>
                ${badges.length > 0 ? `<div class="sanidad-event-card__badges">${badges.join('')}</div>` : ''}
                ${ev.notas ? `<p class="sanidad-event-card__notes">${esc(ev.notas)}</p>` : ''}
                <div class="sanidad-history-item__actions no-print">
                  <button type="button" class="btn btn--secondary btn--sm" data-action="edit-ficha-sanidad" data-event-id="${esc(ev.id)}">Editar</button>
                  <button type="button" class="btn btn--danger-outline btn--sm" data-action="delete-ficha-sanidad" data-event-id="${esc(ev.id)}"${state.isDeleting ? ' disabled' : ''}>Eliminar</button>
                </div>
              </li>
            `;
          }).join('')}
        </ul>
      `;

    return `
      <div class="field-card ficha-detail-panel sanidad-ficha-card" data-ficha-panel="sanidad" data-ficha-animal-id="${esc(animal.id)}">
        <div class="ficha-detail-head">
          <h2 class="field-card__title">Sanidad y Manejo</h2>
          <button type="button" class="btn btn--primary btn--sm no-print" data-action="open-ficha-sanidad-form">+ Registrar evento</button>
        </div>

        ${bannerHTML}
        ${state.fichaNotice ? `<div class="status-banner status-banner--ok" role="status" style="margin:0 0 10px;">${esc(state.fichaNotice)}</div>` : ''}
        ${state.fichaFormOpen ? renderFichaSanidadFormHTML(animal) : ''}

        <div class="ficha-subsection">
          <h3 class="ficha-subsection__title">Historial sanitario (${records.length})</h3>
          ${historyHTML}
        </div>
      </div>
    `;
  }

  function refreshFichaSanidadPanel(animal) {
    const panel = typeof document !== 'undefined' ? document.getElementById('ficha-tab-panel') : null;
    if (!panel || !animal) return;
    panel.innerHTML = renderAnimalSanidadHTML(animal);
    attachFichaPanelListeners(panel, animal);
  }

  function syncFichaDraftFromForm(formEl) {
    if (!formEl || !state.fichaDraft) return;
    const f = formEl.querySelector('#fs-fecha');
    const t = formEl.querySelector('#fs-tipo');
    const p = formEl.querySelector('#fs-producto');
    const d = formEl.querySelector('#fs-dosis');
    const rc = formEl.querySelector('#fs-retiro-carne');
    const rl = formEl.querySelector('#fs-retiro-leche');
    const n = formEl.querySelector('#fs-notas');
    if (f) state.fichaDraft.fecha = f.value;
    if (t) state.fichaDraft.tipo = t.value;
    if (p) state.fichaDraft.producto = p.value;
    if (d) state.fichaDraft.dosis = d.value;
    if (rc) state.fichaDraft.dias_retiro_carne = rc.value;
    if (rl) state.fichaDraft.dias_retiro_leche = rl.value;
    if (n) state.fichaDraft.notas = n.value;
  }

  async function handleFichaSanidadSubmit(formEl, animal) {
    if (state.isSaving) return;
    syncFichaDraftFromForm(formEl);
    state.fichaError = '';
    state.fichaNotice = '';

    const todayISO = getTodayLocalISO();
    const draft = state.fichaDraft;
    const fecha = String(draft.fecha || '').trim();
    const tipo = TIPO_LABEL_MAP[draft.tipo] ? draft.tipo : 'otro';
    const producto = String(draft.producto || '').trim();
    const dosis = String(draft.dosis || '').trim();
    const rcInput = formEl && typeof formEl.querySelector === 'function'
      ? formEl.querySelector('#fs-retiro-carne')
      : null;
    const rlInput = formEl && typeof formEl.querySelector === 'function'
      ? formEl.querySelector('#fs-retiro-leche')
      : null;
    const hasBadRetiroInput = Boolean(
      (rcInput && rcInput.validity && rcInput.validity.badInput) ||
      (rlInput && rlInput.validity && rlInput.validity.badInput)
    );
    const retiroCarne = parseRetiroDias(draft.dias_retiro_carne);
    const retiroLeche = parseRetiroDias(draft.dias_retiro_leche);
    const notas = String(draft.notas || '').trim();

    if (!parseCalendarDateParts(fecha)) {
      state.fichaError = 'Ingrese una fecha válida (AAAA-MM-DD).';
      refreshFichaSanidadPanel(animal);
      return;
    }
    if (fecha > todayISO) {
      state.fichaError = `La fecha no puede ser futura (máximo hoy: ${formatDateDisplay(todayISO)}).`;
      refreshFichaSanidadPanel(animal);
      return;
    }
    if (!producto) {
      state.fichaError = 'El nombre del producto es obligatorio.';
      refreshFichaSanidadPanel(animal);
      return;
    }
    if (hasBadRetiroInput || retiroCarne === null || retiroLeche === null) {
      state.fichaError = `Los días de retiro deben ser números enteros entre 0 y ${MAX_RETIRO_DIAS} (sin signos, decimales ni letras).`;
      refreshFichaSanidadPanel(animal);
      return;
    }

    const recordData = {
      tipo,
      animal_id: animal.id,
      lote_aplicacion: String(animal.lote || '').trim(),
      evento_lote_id: null,
      fecha,
      producto,
      dosis,
      dias_retiro_carne: retiroCarne,
      dias_retiro_leche: retiroLeche,
      notas
    };

    const wasEdit = Boolean(state.fichaEditingId);
    if (wasEdit) {
      const existing = state.events.find((r) => r && r.id === state.fichaEditingId);
      if (existing) {
        recordData.id = existing.id;
        recordData.created_at = existing.created_at;
        recordData.evento_lote_id = existing.evento_lote_id || null;
        recordData.lote_aplicacion = typeof existing.lote_aplicacion === 'string'
          ? existing.lote_aplicacion
          : recordData.lote_aplicacion;
        recordData.deleted = false;
      }
    }

    const reqSession = state.fichaSession;
    const targetAnimalId = animal && animal.id ? animal.id : null;
    state.isSaving = true;
    const btn = typeof document !== 'undefined' ? document.getElementById('btn-fs-submit') : null;
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Guardando…';
    }
    try {
      const saved = await DB.put('manejo_sanidad', recordData);
      upsertEventsInMemory(saved);
      if (state.fichaSession === reqSession && state.fichaAnimalId === targetAnimalId) {
        discardFichaUnsavedChanges();
        state.fichaNotice = wasEdit ? 'Evento sanitario actualizado.' : 'Evento sanitario registrado.';
      }
      await host.refreshStats();
      host.showToast(wasEdit ? 'Evento actualizado.' : 'Evento registrado.');
      state.isSaving = false;
      if (isFichaSanidadSessionValid(reqSession, targetAnimalId)) {
        refreshFichaSanidadPanel(animal);
      }
    } catch (err) {
      host.reportError(err, 'Error guardando evento sanitario');
      state.isSaving = false;
      if (state.fichaSession === reqSession && state.fichaAnimalId === targetAnimalId) {
        state.fichaError = err && err.message ? err.message : 'No se pudo guardar el evento.';
        if (isFichaSanidadSessionValid(reqSession, targetAnimalId)) {
          refreshFichaSanidadPanel(animal);
        }
      }
    } finally {
      state.isSaving = false;
      if (typeof document !== 'undefined') {
        const curBtn = document.getElementById('btn-fs-submit');
        if (curBtn) curBtn.disabled = false;
        const cancelBtn = typeof document.querySelector === 'function'
          ? document.querySelector('#ficha-sanidad-form [data-action="close-ficha-sanidad-form"]')
          : null;
        if (cancelBtn) cancelBtn.disabled = false;
      }
    }
  }

  async function deleteFichaSanidadEvent(animal, eventId) {
    if (state.isDeleting || !eventId) return;
    const reqSession = state.fichaSession;
    const targetAnimalId = animal && animal.id ? animal.id : null;
    state.isDeleting = true;
    try {
      const deletedRec = await DB.softDelete('manejo_sanidad', eventId);
      if (deletedRec) {
        upsertEventsInMemory(deletedRec);
      }
      if (state.fichaSession === reqSession && state.fichaAnimalId === targetAnimalId) {
        if (state.fichaEditingId === eventId) {
          discardFichaUnsavedChanges();
        }
        state.fichaNotice = 'Evento sanitario eliminado.';
      }
      await host.refreshStats();
      host.showToast('Evento eliminado.');
      state.isDeleting = false;
      if (isFichaSanidadSessionValid(reqSession, targetAnimalId)) {
        refreshFichaSanidadPanel(animal);
      }
    } catch (err) {
      host.reportError(err, 'Error eliminando evento sanitario');
      state.isDeleting = false;
      if (state.fichaSession === reqSession && state.fichaAnimalId === targetAnimalId) {
        state.fichaError = err && err.message ? err.message : 'No se pudo eliminar el evento.';
        if (isFichaSanidadSessionValid(reqSession, targetAnimalId)) {
          refreshFichaSanidadPanel(animal);
        }
      }
    } finally {
      state.isDeleting = false;
    }
  }

  function unbindFichaPanelListeners() {
    if (fichaPanelEl) {
      if (fichaPanelClick) fichaPanelEl.removeEventListener('click', fichaPanelClick);
      if (fichaPanelSubmit) fichaPanelEl.removeEventListener('submit', fichaPanelSubmit);
      if (fichaPanelInput) fichaPanelEl.removeEventListener('input', fichaPanelInput);
      if (fichaPanelChange) fichaPanelEl.removeEventListener('change', fichaPanelChange);
    }
    fichaPanelEl = null;
    fichaPanelClick = null;
    fichaPanelSubmit = null;
    fichaPanelInput = null;
    fichaPanelChange = null;
  }

  function attachFichaPanelListeners(panelEl, animal) {
    unbindFichaPanelListeners();
    if (!panelEl || !animal) return;
    fichaPanelEl = panelEl;

    fichaPanelInput = (event) => {
      const formEl = event.target.closest('#ficha-sanidad-form');
      if (formEl) syncFichaDraftFromForm(formEl);
    };

    fichaPanelChange = (event) => {
      const formEl = event.target.closest('#ficha-sanidad-form');
      if (formEl) syncFichaDraftFromForm(formEl);
    };

    fichaPanelSubmit = (event) => {
      const formEl = event.target.closest('#ficha-sanidad-form');
      if (!formEl) return;
      event.preventDefault();
      handleFichaSanidadSubmit(formEl, animal);
    };

    fichaPanelClick = (event) => {
      if (event.target.closest('[data-action="open-ficha-sanidad-form"]')) {
        const startNew = () => {
          state.fichaFormOpen = true;
          state.fichaEditingId = null;
          state.fichaDraft = createEmptyEventDraft();
          state.fichaInitialSnapshot = buildEventDraftSnapshot(state.fichaDraft);
          state.fichaError = '';
          state.fichaNotice = '';
          refreshFichaSanidadPanel(animal);
          const input = document.getElementById('fs-producto');
          if (input && typeof input.focus === 'function') input.focus();
        };
        if (hasFichaUnsavedChanges()) {
          host.openConfirmModal({
            pushHistory: true,
            unwindBeforeLeave: true,
            title: 'Cambios sin guardar',
            message: 'Hay un evento sanitario en edición sin guardar. ¿Desea descartarlo?',
            stayLabel: 'Seguir editando',
            leaveLabel: 'Descartar',
            onLeave: startNew
          });
          return;
        }
        startNew();
        return;
      }

      if (event.target.closest('[data-action="close-ficha-sanidad-form"]')) {
        const closeIt = () => {
          discardFichaUnsavedChanges();
          refreshFichaSanidadPanel(animal);
        };
        if (hasFichaUnsavedChanges()) {
          host.openConfirmModal({
            pushHistory: true,
            unwindBeforeLeave: true,
            title: 'Cambios sin guardar',
            message: 'Tiene datos sin guardar en el formulario sanitario. ¿Desea descartarlos?',
            stayLabel: 'Seguir editando',
            leaveLabel: 'Descartar',
            onLeave: closeIt
          });
          return;
        }
        closeIt();
        return;
      }

      const editBtn = event.target.closest('[data-action="edit-ficha-sanidad"]');
      if (editBtn) {
        const recId = editBtn.getAttribute('data-event-id');
        const target = state.events.find((r) => r && r.id === recId && r.deleted !== true);
        if (!target) return;
        const startEdit = () => {
          const parsedCarne = parseRetiroDias(target.dias_retiro_carne);
          const parsedLeche = parseRetiroDias(target.dias_retiro_leche);
          state.fichaFormOpen = true;
          state.fichaEditingId = target.id;
          state.fichaDraft = {
            fecha: target.fecha || getTodayLocalISO(),
            tipo: TIPO_LABEL_MAP[target.tipo] ? target.tipo : 'otro',
            producto: target.producto || '',
            dosis: target.dosis || '',
            dias_retiro_carne: String(parsedCarne === null || parsedCarne === undefined ? 0 : parsedCarne),
            dias_retiro_leche: String(parsedLeche === null || parsedLeche === undefined ? 0 : parsedLeche),
            notas: target.notas || ''
          };
          state.fichaInitialSnapshot = buildEventDraftSnapshot(state.fichaDraft);
          state.fichaError = '';
          state.fichaNotice = '';
          refreshFichaSanidadPanel(animal);
          const input = document.getElementById('fs-producto');
          if (input && typeof input.focus === 'function') input.focus();
        };
        if (hasFichaUnsavedChanges()) {
          host.openConfirmModal({
            pushHistory: true,
            unwindBeforeLeave: true,
            title: 'Cambios sin guardar',
            message: 'Hay un evento sanitario sin guardar. ¿Desea descartarlo para editar otro?',
            stayLabel: 'Seguir editando',
            leaveLabel: 'Descartar',
            onLeave: startEdit
          });
          return;
        }
        startEdit();
        return;
      }

      const delBtn = event.target.closest('[data-action="delete-ficha-sanidad"]');
      if (delBtn) {
        if (state.isDeleting) return;
        const recId = delBtn.getAttribute('data-event-id');
        const target = state.events.find((r) => r && r.id === recId && r.deleted !== true);
        if (!target) return;
        host.openConfirmModal({
          pushHistory: true,
          unwindBeforeLeave: true,
          title: 'Eliminar evento sanitario',
          message: `¿Desea eliminar "${target.producto || 'Evento'}" del ${formatDateDisplay(target.fecha)}?`,
          stayLabel: 'Cancelar',
          leaveLabel: 'Eliminar',
          onLeave: () => {
            deleteFichaSanidadEvent(animal, recId);
          }
        });
      }
    };

    panelEl.addEventListener('click', fichaPanelClick);
    panelEl.addEventListener('submit', fichaPanelSubmit);
    panelEl.addEventListener('input', fichaPanelInput);
    panelEl.addEventListener('change', fichaPanelChange);
  }

  function bindAnimalSanidadEvents(panelEl, animal) {
    unbindFichaPanelListeners();
    if (!panelEl || !animal) return;
    state.fichaSession += 1;
    state.fichaAnimalId = animal.id;
    attachFichaPanelListeners(panelEl, animal);
    if (!state.loaded) {
      const reqSession = state.fichaSession;
      const targetAnimalId = animal.id;
      ensureLoaded().then(() => {
        if (isFichaSanidadSessionValid(reqSession, targetAnimalId)) {
          refreshFichaSanidadPanel(animal);
        }
      }).catch((err) => host.reportError(err, 'Error cargando sanidad del animal'));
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
    return viewName === 'manejo-sanidad';
  }

  function resetOutletListeners() {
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

  function onBeforeEnter(_viewName, _params, options = {}) {
    state.notice = '';
    state.error = '';
    if (options && options.initialTab) {
      state.activeTab = getValidTab(options.initialTab);
    }
    if (state.activeTab === 'jornada') {
      ensureJornadaDraft();
    }
  }

  function renderView(_viewName, _params, outletArg) {
    const outlet = outletArg || (typeof document !== 'undefined' ? document.getElementById('view-outlet') : null);
    if (!outlet) return;
    state.activeView = 'manejo-sanidad';

    if (!state.loaded) {
      outlet.innerHTML = `
        <header class="view-header">
          <span class="view-header__kicker">Manejo y Sanidad</span>
          <h1 class="view-header__title">Sanidad y Manejo</h1>
        </header>
        <div class="field-card"><p class="form-hint" style="margin:0;">Cargando registros sanitarios…</p></div>
      `;
      ensureLoaded()
        .then(() => {
          if (state.activeView === 'manejo-sanidad') {
            host.rerenderCurrentView(false);
          }
        })
        .catch((err) => host.reportError(err, 'Error cargando sanidad'));
      return;
    }

    outlet.innerHTML = renderMainSanidadView();
  }

  function bindViewEvents(_viewName, _params, outletArg) {
    const outlet = outletArg || (typeof document !== 'undefined' ? document.getElementById('view-outlet') : null);
    if (!outlet) return;
    resetOutletListeners();
    delegatedOutletEl = outlet;

    activeOutletInput = (event) => {
      const formEl = event.target.closest('#sanidad-jornada-form');
      if (formEl) {
        syncJornadaDraftFromForm(formEl);
      }
    };

    activeOutletChange = (event) => {
      const target = event.target;
      if (target.closest('#sanidad-jornada-form')) {
        if (target.id === 'sj-lote') {
          state.jornadaLote = target.value;
          state.jornadaDeselectedIds = new Set();
          const checklistEl = document.getElementById('sj-checklist');
          if (checklistEl) {
            const loteAnimals = getAnimalsForJornadaLote(getActiveAnimals());
            checklistEl.innerHTML = loteAnimals.length === 0
              ? '<p class="form-hint" style="margin:8px 0 0;">No hay animales activos en este lote.</p>'
              : loteAnimals.map((a) => {
                const meta = [a.categoria || 'Bovino', a.lote || 'Sin lote'].join(' · ');
                return `
                  <label class="sanidad-check-row is-checked">
                    <input type="checkbox" class="sanidad-check-row__box" data-jornada-animal="${esc(a.id)}" checked>
                    <span class="sanidad-check-row__info">
                      <strong>#${esc(a.chapeta)}${a.nombre ? ` · ${esc(a.nombre)}` : ''}</strong>
                      <span>${esc(meta)}</span>
                    </span>
                  </label>
                `;
              }).join('');
          }
          updateJornadaSelectionUI();
          return;
        }

        const animalBox = target.closest('[data-jornada-animal]');
        if (animalBox) {
          const animalId = animalBox.getAttribute('data-jornada-animal');
          if (animalId) {
            if (animalBox.checked) {
              state.jornadaDeselectedIds.delete(animalId);
            } else {
              state.jornadaDeselectedIds.add(animalId);
            }
            const labelRow = animalBox.closest('.sanidad-check-row');
            if (labelRow) labelRow.classList.toggle('is-checked', animalBox.checked);
            updateJornadaSelectionUI();
          }
          return;
        }

        const formEl = target.closest('#sanidad-jornada-form');
        if (formEl) syncJornadaDraftFromForm(formEl);
        return;
      }

      if (target.id === 'sh-filter-tipo') {
        state.histFilterTipo = target.value;
        state.histVisibleLimit = HISTORY_PAGE_SIZE;
        host.rerenderCurrentView(false);
        return;
      }
      if (target.id === 'sh-filter-lote') {
        state.histFilterLote = target.value;
        state.histVisibleLimit = HISTORY_PAGE_SIZE;
        host.rerenderCurrentView(false);
      }
    };

    activeOutletSubmit = (event) => {
      const formEl = event.target.closest('#sanidad-jornada-form');
      if (!formEl) return;
      event.preventDefault();
      handleJornadaSubmit(formEl);
    };

    activeOutletClick = (event) => {
      const tabBtn = event.target.closest('[data-sanidad-tab]');
      if (tabBtn) {
        const nextTab = tabBtn.getAttribute('data-sanidad-tab');
        if (nextTab) requestTabChange(nextTab);
        return;
      }

      const openFichaBtn = event.target.closest('[data-open-sanidad-ficha]');
      if (openFichaBtn) {
        const animalId = openFichaBtn.getAttribute('data-open-sanidad-ficha');
        if (animalId) openAnimalSanidadFicha(animalId);
        return;
      }

      if (event.target.closest('[data-action="sj-select-all"]')) {
        state.jornadaDeselectedIds = new Set();
        outlet.querySelectorAll('[data-jornada-animal]').forEach((box) => {
          box.checked = true;
          const row = box.closest('.sanidad-check-row');
          if (row) row.classList.add('is-checked');
        });
        updateJornadaSelectionUI();
        return;
      }

      if (event.target.closest('[data-action="sj-select-none"]')) {
        getAnimalsForJornadaLote(getActiveAnimals()).forEach((a) => {
          state.jornadaDeselectedIds.add(a.id);
        });
        outlet.querySelectorAll('[data-jornada-animal]').forEach((box) => {
          box.checked = false;
          const row = box.closest('.sanidad-check-row');
          if (row) row.classList.remove('is-checked');
        });
        updateJornadaSelectionUI();
        return;
      }

      if (event.target.closest('[data-action="sh-load-more"]')) {
        state.histVisibleLimit += HISTORY_PAGE_SIZE;
        host.rerenderCurrentView(false);
        return;
      }

      const delBtn = event.target.closest('[data-action="delete-sanidad-event"]');
      if (delBtn) {
        if (state.isDeleting) return;
        const evId = delBtn.getAttribute('data-event-id');
        const target = state.events.find((r) => r && r.id === evId && r.deleted !== true);
        if (!target) return;
        host.openConfirmModal({
          pushHistory: true,
          unwindBeforeLeave: true,
          title: 'Eliminar registro sanitario',
          message: `¿Desea eliminar "${target.producto || 'Evento'}" del ${formatDateDisplay(target.fecha)}?`,
          stayLabel: 'Cancelar',
          leaveLabel: 'Eliminar',
          onLeave: () => {
            deleteSanidadEventFromList(evId);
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
    state.fichaSession += 1;
    resetOutletListeners();
    unbindFichaPanelListeners();
    state.activeView = null;
  }

  global.CG_SANIDAD = Object.freeze({
    id: 'sanidad',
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
    setActiveTab,
    requestTabChange,
    getInicioRetirosSummary,

    // Integración con hato-ficha
    renderAnimalSanidadHTML,
    bindAnimalSanidadEvents,
    hasFichaUnsavedChanges,
    discardFichaUnsavedChanges,
    resetFichaState,

    // Utilidades puras y constantes
    TIPOS_SANIDAD,
    MAX_RETIRO_DIAS,
    getTodayLocalISO,
    parseCalendarDateParts,
    addCalendarDays,
    diffCalendarDays,
    parseRetiroDias,
    computeRecordWithdrawal,
    getAnimalWithdrawalStatus,
    computeActiveWithdrawals,
    reloadFromDB
  });
})(window);
