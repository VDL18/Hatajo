/**
 * Hatajo — Módulo de Pesajes y GDP (kg/d)
 * Almacén: pesajes (ControlGanaderoDB v1)
 * Cero dependencias externas · ES6+ estándar · Rutas estrictamente relativas
 */
(function (global) {
  'use strict';

  const DB = global.CG_DB;
  if (!DB) {
    throw new Error('El módulo de base de datos (CG_DB) no está disponible para Pesajes.');
  }

  /* ========================================================================
     Constantes de Dominio
     ======================================================================== */

  const ETAPAS_PESAJE = Object.freeze(['', 'Rutina', 'Nacimiento', 'Destete', 'Venta']);
  const MAX_WEIGHT_WARNING_KG = 1200;
  const SIN_LOTE_FILTER_TOKEN = '__SIN_LOTE__';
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
    pesajes: [],
    pesajesByAnimalId: new Map(),
    fallbackAnimals: [],
    isSaving: false,
    isDeleting: false,

    // Vista principal: jornada rápida en manga
    jornadaFecha: '',
    jornadaEtapa: '',
    filterLote: 'Todos',
    searchQuery: '',
    draftWeightsByAnimalId: Object.create(null),
    jornadaError: '',
    jornadaNotice: '',

    // Pestaña Peso y GDP en hato-ficha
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
  let fichaPanelEl = null;
  let fichaPanelClick = null;
  let fichaPanelSubmit = null;
  let fichaPanelInput = null;
  let fichaPanelChange = null;
  let searchDebounceTimer = null;
  let activeLoadPromise = null;

  /* ========================================================================
     Utilidades Puras de Fecha, Texto, Peso y GDP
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

  function parseWeightKg(raw) {
    if (raw === null || typeof raw === 'undefined') return null;
    if (typeof raw === 'number') {
      if (!Number.isFinite(raw) || raw <= 0) return null;
      const rounded = Math.round(raw * 100) / 100;
      return rounded > 0 ? rounded : null;
    }
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (!/^\d+([.,]\d{1,2})?$/.test(trimmed)) return null;
    const normalized = trimmed.replace(',', '.');
    const num = Number(normalized);
    if (!Number.isFinite(num) || num <= 0) return null;
    const rounded = Math.round(num * 100) / 100;
    return rounded > 0 ? rounded : null;
  }

  function formatWeightKg(val) {
    const num = parseWeightKg(val);
    if (num === null) return '—';
    return Number.isInteger(num) ? `${num} kg` : `${num.toFixed(1).replace(/\.0$/, '')} kg`;
  }

  function formatWeightExact(val) {
    const num = parseWeightKg(val);
    if (num === null) return '';
    return String(num);
  }

  function getEtapaLabel(etapa) {
    const clean = typeof etapa === 'string' ? etapa.trim() : '';
    return clean || 'Sin especificar';
  }

  function comparePesajeAsc(a, b) {
    const fa = String(a && a.fecha ? a.fecha : '');
    const fb = String(b && b.fecha ? b.fecha : '');
    if (fa !== fb) return fa < fb ? -1 : 1;

    const ca = String(a && a.created_at ? a.created_at : '');
    const cb = String(b && b.created_at ? b.created_at : '');
    if (ca !== cb) return ca < cb ? -1 : 1;

    const ua = String(a && a.updated_at ? a.updated_at : '');
    const ub = String(b && b.updated_at ? b.updated_at : '');
    if (ua !== ub) return ua < ub ? -1 : 1;

    const ia = String(a && a.id ? a.id : '');
    const ib = String(b && b.id ? b.id : '');
    if (ia !== ib) return ia < ib ? -1 : 1;
    return 0;
  }

  function calculateGDPStats(records) {
    const list = Array.isArray(records) ? records : [];
    const valid = [];

    for (let i = 0; i < list.length; i += 1) {
      const r = list[i];
      if (!r || r.deleted === true) continue;
      const peso = parseWeightKg(r.peso_kg);
      if (peso === null) continue;
      const fechaRaw = typeof r.fecha === 'string' ? r.fecha.trim() : '';
      if (!parseCalendarDateParts(fechaRaw)) continue;
      valid.push(Object.assign({}, r, { fecha: fechaRaw, peso_kg: peso }));
    }

    valid.sort(comparePesajeAsc);

    const count = valid.length;
    const distinctDates = new Set();
    for (let i = 0; i < count; i += 1) {
      distinctDates.add(valid[i].fecha);
    }
    const distinctDatesCount = distinctDates.size;

    const lastRecord = count > 0 ? valid[count - 1] : null;
    const firstRecord = count > 0 ? valid[0] : null;

    let prevDistinctRecord = null;
    let diasUltimoTramo = null;
    let gdpUltimoTramo = null;

    if (count >= 2 && lastRecord) {
      for (let i = count - 2; i >= 0; i -= 1) {
        if (valid[i].fecha < lastRecord.fecha) {
          prevDistinctRecord = valid[i];
          break;
        }
      }
      if (prevDistinctRecord) {
        const dias = diffCalendarDays(prevDistinctRecord.fecha, lastRecord.fecha);
        if (dias !== null && dias >= 1) {
          diasUltimoTramo = dias;
          const rawGdp = (lastRecord.peso_kg - prevDistinctRecord.peso_kg) / dias;
          gdpUltimoTramo = Number.isFinite(rawGdp) ? rawGdp : null;
        }
      }
    }

    let diasTotal = null;
    let gdpTotal = null;
    if (count >= 3 && firstRecord && lastRecord && firstRecord.fecha < lastRecord.fecha) {
      const totalDays = diffCalendarDays(firstRecord.fecha, lastRecord.fecha);
      if (totalDays !== null && totalDays >= 1) {
        diasTotal = totalDays;
        const rawTotal = (lastRecord.peso_kg - firstRecord.peso_kg) / totalDays;
        gdpTotal = Number.isFinite(rawTotal) ? rawTotal : null;
      }
    }

    const isNegativeUltimo = gdpUltimoTramo !== null &&
      Number.isFinite(gdpUltimoTramo) &&
      (Math.round(gdpUltimoTramo * 100) / 100) < 0;

    const isNegativeTotal = gdpTotal !== null &&
      Number.isFinite(gdpTotal) &&
      (Math.round(gdpTotal * 100) / 100) < 0;

    return {
      sorted: valid,
      count,
      distinctDatesCount,
      lastRecord,
      prevDistinctRecord,
      diasUltimoTramo,
      gdpUltimoTramo,
      isNegativeUltimo,
      firstRecord,
      diasTotal,
      gdpTotal,
      isNegativeTotal
    };
  }

  function formatGDP(value) {
    if (value === null || typeof value === 'undefined' || !Number.isFinite(value)) {
      return 'Sin datos';
    }
    const rounded = Math.round(value * 100) / 100;
    if (rounded === 0) return '0.00 kg/d';
    if (rounded > 0) return `+${rounded.toFixed(2)} kg/d`;
    return `${rounded.toFixed(2)} kg/d`;
  }

  /* ========================================================================
     Caché Local e Integración con Hato
     ======================================================================== */

  function rebuildIndex() {
    const map = new Map();
    for (let i = 0; i < state.pesajes.length; i += 1) {
      const rec = state.pesajes[i];
      if (!rec || rec.deleted === true || !rec.animal_id) continue;
      if (!map.has(rec.animal_id)) {
        map.set(rec.animal_id, []);
      }
      map.get(rec.animal_id).push(rec);
    }
    map.forEach((arr) => {
      arr.sort(comparePesajeAsc);
    });
    state.pesajesByAnimalId = map;
  }

  function upsertPesajesInMemory(savedList) {
    const items = Array.isArray(savedList) ? savedList : [savedList];
    items.forEach((rec) => {
      if (!rec || !rec.id) return;
      const idx = state.pesajes.findIndex((x) => x && x.id === rec.id);
      if (rec.deleted === true) {
        if (idx >= 0) state.pesajes.splice(idx, 1);
      } else if (idx >= 0) {
        state.pesajes[idx] = rec;
      } else {
        state.pesajes.push(rec);
      }
    });
    rebuildIndex();
  }

  async function reloadFromDB() {
    const tasks = [DB.getAll('pesajes')];
    const hasHato = Boolean(global.CG_HATO && typeof global.CG_HATO.getAnimals === 'function');
    if (!hasHato) {
      tasks.push(DB.getAll('animales'));
    }
    const results = await Promise.all(tasks);
    state.pesajes = Array.isArray(results[0])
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

  /* ========================================================================
     Control de Borradores y Estado Sin Guardar
     ======================================================================== */

  function getDraftEntriesCount() {
    const keys = Object.keys(state.draftWeightsByAnimalId);
    let count = 0;
    for (let i = 0; i < keys.length; i += 1) {
      const val = String(state.draftWeightsByAnimalId[keys[i]] || '').trim();
      if (val !== '') count += 1;
    }
    return count;
  }

  function clearJornadaDraft() {
    state.draftWeightsByAnimalId = Object.create(null);
    state.jornadaError = '';
  }

  function buildFichaDraftSnapshot(draft) {
    if (!draft || typeof draft !== 'object') return '';
    return JSON.stringify({
      fecha: String(draft.fecha || ''),
      peso_kg: String(draft.peso_kg || ''),
      etapa: String(draft.etapa || ''),
      notas: String(draft.notas || '')
    });
  }

  function createEmptyFichaDraft() {
    return {
      fecha: getTodayLocalISO(),
      peso_kg: '',
      etapa: '',
      notas: ''
    };
  }

  function hasFichaUnsavedChanges() {
    if (!state.fichaFormOpen || !state.fichaDraft) return false;
    return buildFichaDraftSnapshot(state.fichaDraft) !== state.fichaInitialSnapshot;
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
    if (state.activeView === 'manejo-pesajes') {
      return getDraftEntriesCount() > 0;
    }
    return false;
  }

  function discardUnsavedChanges() {
    clearJornadaDraft();
    state.jornadaNotice = '';
  }

  /* ========================================================================
     Vista Principal: Jornada Rápida en Manga (manejo-pesajes)
     ======================================================================== */

  function getFilteredAnimalsForJornada(activeAnimals) {
    const q = normalizeSearchText(state.searchQuery);
    const loteFilter = state.filterLote || 'Todos';
    const loteFilterKey = (loteFilter !== 'Todos' && loteFilter !== SIN_LOTE_FILTER_TOKEN)
      ? normalizeSearchText(loteFilter)
      : '';
    return (activeAnimals || []).filter((a) => {
      const animalLote = String(a.lote || '').trim();
      if (loteFilter === SIN_LOTE_FILTER_TOKEN) {
        if (animalLote !== '') return false;
      } else if (loteFilter !== 'Todos') {
        if (normalizeSearchText(animalLote) !== loteFilterKey) return false;
      }
      if (q) {
        const hay = normalizeSearchText([a.chapeta, a.nombre, a.categoria, animalLote].filter(Boolean).join(' '));
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderJornadaAnimalRowHTML(animal) {
    const records = state.pesajesByAnimalId.get(animal.id) || [];
    const stats = calculateGDPStats(records);
    const last = stats.lastRecord;
    const rawDraft = typeof state.draftWeightsByAnimalId[animal.id] === 'string'
      ? state.draftWeightsByAnimalId[animal.id]
      : '';
    const trimmed = rawDraft.trim();
    const parsed = trimmed !== '' ? parseWeightKg(trimmed) : null;
    const hasError = trimmed !== '' && parsed === null;
    const hasHighWarning = parsed !== null && parsed > MAX_WEIGHT_WARNING_KG;

    const rowCls = [
      'pesajes-row',
      trimmed !== '' && !hasError ? 'is-filled' : '',
      hasError ? 'has-error' : '',
      hasHighWarning ? 'is-high' : ''
    ].filter(Boolean).join(' ');

    let lastInfoHTML = '<span class="pesajes-row__last pesajes-row__last--empty">Sin pesajes</span>';
    if (last) {
      const gdpChip = stats.gdpUltimoTramo !== null
        ? ` · <span class="pesajes-inline-gdp${stats.isNegativeUltimo ? ' is-negative' : ''}">${esc(formatGDP(stats.gdpUltimoTramo))}</span>`
        : '';
      lastInfoHTML = `<span class="pesajes-row__last">Último: <strong>${esc(formatWeightKg(last.peso_kg))}</strong> (${esc(formatDateDisplay(last.fecha))})${gdpChip}</span>`;
    }

    const metaParts = [animal.categoria || 'Bovino'];
    if (animal.lote) metaParts.push(animal.lote);
    const metaText = metaParts.join(' · ');

    const rowErrText = hasError
      ? 'Sin separador de miles; máximo 2 decimales (ej. 450 o 450.5)'
      : (hasHighWarning ? 'Peso alto (> 1200 kg): se pedirá confirmar' : '');

    return `
      <div class="${rowCls}" data-pesaje-row="${esc(animal.id)}">
        <div class="pesajes-row__info">
          <div class="pesajes-row__title">
            <strong class="pesajes-row__chapeta">#${esc(animal.chapeta)}</strong>
            ${animal.nombre ? `<span class="pesajes-row__nombre">${esc(animal.nombre)}</span>` : ''}
          </div>
          <span class="pesajes-row__meta">${esc(metaText)}</span>
          ${lastInfoHTML}
          <span class="pesajes-row__msg${hasError ? ' is-error' : (hasHighWarning ? ' is-warn' : '')}" data-pesaje-msg="${esc(animal.id)}"${rowErrText ? '' : ' hidden'}>${esc(rowErrText)}</span>
        </div>
        <div class="pesajes-row__input-wrap">
          <label class="sr-only" for="pesaje-kg-${esc(animal.id)}">Peso en kg para chapeta ${esc(animal.chapeta)}</label>
          <input
            type="text"
            id="pesaje-kg-${esc(animal.id)}"
            class="form-input pesajes-row__input"
            inputmode="decimal"
            autocomplete="off"
            placeholder="kg"
            value="${esc(rawDraft)}"
            data-pesaje-input="${esc(animal.id)}"
          >
          <span class="pesajes-row__unit" aria-hidden="true">kg</span>
        </div>
      </div>
    `;
  }

  function renderJornadaListHTML(activeAnimals) {
    const filtered = getFilteredAnimalsForJornada(activeAnimals);
    if (activeAnimals.length === 0) {
      return `
        <div class="field-card empty-state">
          <h2 class="empty-state__title">Aún no hay animales activos</h2>
          <p class="empty-state__desc">Registre animales en el Hato para capturar pesajes en manga.</p>
          <div class="btn-row" style="justify-content:center;">
            <button type="button" class="btn btn--primary btn--sm" data-action="pesajes-goto-hato">Ir a Hato</button>
          </div>
        </div>
      `;
    }

    if (filtered.length === 0) {
      return `
        <div class="field-card empty-state-inline">
          <p class="empty-state__desc" style="margin:0;">No hay animales activos que coincidan con el lote o la búsqueda actual.</p>
        </div>
      `;
    }

    return filtered.map(renderJornadaAnimalRowHTML).join('');
  }

  function renderJornadaView() {
    const todayISO = getTodayLocalISO();
    if (!state.jornadaFecha) {
      state.jornadaFecha = todayISO;
    }

    const activeAnimals = getActiveAnimals();
    const lotes = getAvailableLotes(activeAnimals);
    const hasSinLote = activeAnimals.some((a) => !String(a.lote || '').trim());
    const draftCount = getDraftEntriesCount();

    const etapaOptionsHTML = ETAPAS_PESAJE.map((etapa) => {
      const label = getEtapaLabel(etapa);
      return `<option value="${esc(etapa)}"${state.jornadaEtapa === etapa ? ' selected' : ''}>${esc(label)}</option>`;
    }).join('');

    const filterLoteKey = (state.filterLote !== 'Todos' && state.filterLote !== SIN_LOTE_FILTER_TOKEN)
      ? normalizeSearchText(state.filterLote)
      : '';
    const loteOptionsHTML = [
      `<option value="Todos"${state.filterLote === 'Todos' ? ' selected' : ''}>Todos los lotes</option>`,
      ...lotes.map((l) => `<option value="${esc(l)}"${filterLoteKey && normalizeSearchText(l) === filterLoteKey ? ' selected' : ''}>${esc(l)}</option>`),
      (hasSinLote || state.filterLote === SIN_LOTE_FILTER_TOKEN)
        ? `<option value="${esc(SIN_LOTE_FILTER_TOKEN)}"${state.filterLote === SIN_LOTE_FILTER_TOKEN ? ' selected' : ''}>Sin lote asignado</option>`
        : ''
    ].filter(Boolean).join('');

    return `
      <header class="view-header">
        <span class="view-header__kicker">Manejo y Sanidad</span>
        <h1 class="view-header__title">Pesajes y GDP</h1>
        <p class="view-header__desc">Jornada rápida en manga: escriba solo los animales pesados hoy y guarde en un solo toque.</p>
      </header>

      ${state.jornadaNotice ? `<div class="status-banner status-banner--ok" role="status" style="margin-top:0;margin-bottom:12px;">${esc(state.jornadaNotice)}</div>` : ''}
      ${state.jornadaError ? `<div class="status-banner status-banner--error" role="alert" style="margin-top:0;margin-bottom:12px;">${esc(state.jornadaError)}</div>` : ''}

      <section class="field-card pesajes-controls-card">
        <div class="form-grid form-grid--two">
          <div class="form-field">
            <label class="form-label" for="pesajes-jornada-fecha">Fecha del pesaje</label>
            <input
              type="date"
              id="pesajes-jornada-fecha"
              class="form-input"
              max="${esc(todayISO)}"
              value="${esc(state.jornadaFecha)}"
            >
          </div>

          <div class="form-field">
            <label class="form-label" for="pesajes-jornada-etapa">Etapa (opcional)</label>
            <select id="pesajes-jornada-etapa" class="form-input form-select">
              ${etapaOptionsHTML}
            </select>
          </div>
        </div>

        <div class="form-grid form-grid--two" style="margin-top:10px;">
          <div class="form-field">
            <label class="form-label" for="pesajes-filter-lote">Lote</label>
            <select id="pesajes-filter-lote" class="form-input form-select">
              ${loteOptionsHTML}
            </select>
          </div>

          <div class="form-field">
            <label class="form-label" for="pesajes-search-input">Buscar chapeta o nombre</label>
            <input
              type="search"
              id="pesajes-search-input"
              class="form-input"
              placeholder="Ej. 104, Estrella..."
              autocomplete="off"
              value="${esc(state.searchQuery)}"
            >
          </div>
        </div>
      </section>

      <section class="pesajes-save-bar">
        <div class="pesajes-save-bar__meta">
          <span id="pesajes-filled-summary" class="pesajes-save-bar__count">
            ${draftCount === 0
              ? 'Ningún peso ingresado aún'
              : `${draftCount} ${draftCount === 1 ? 'peso listo para guardar' : 'pesos listos para guardar'}`}
          </span>
          <span class="form-hint" style="margin:0;">No use separador de miles; hasta 2 decimales con punto o coma (ej. 450 o 450.5).</span>
        </div>
        <div class="pesajes-save-bar__actions">
          <button
            type="button"
            id="btn-pesajes-clear"
            class="btn btn--secondary btn--sm"
            ${draftCount === 0 || state.isSaving ? ' disabled' : ''}
          >Limpiar</button>
          <button
            type="button"
            id="btn-pesajes-save-batch"
            class="btn btn--primary"
            ${draftCount === 0 || state.isSaving ? ' disabled' : ''}
          >${state.isSaving ? 'Guardando…' : `Guardar pesajes (${draftCount})`}</button>
        </div>
      </section>

      <section id="pesajes-animals-list" class="pesajes-list" aria-label="Animales activos para pesar">
        ${renderJornadaListHTML(activeAnimals)}
      </section>
    `;
  }

  function updateJornadaCountUI() {
    const count = getDraftEntriesCount();
    const saveBtn = document.getElementById('btn-pesajes-save-batch');
    const clearBtn = document.getElementById('btn-pesajes-clear');
    const summaryEl = document.getElementById('pesajes-filled-summary');

    if (saveBtn) {
      saveBtn.disabled = count === 0 || state.isSaving;
      saveBtn.textContent = state.isSaving ? 'Guardando…' : `Guardar pesajes (${count})`;
    }
    if (clearBtn) {
      clearBtn.disabled = count === 0 || state.isSaving;
    }
    if (summaryEl) {
      summaryEl.textContent = count === 0
        ? 'Ningún peso ingresado aún'
        : `${count} ${count === 1 ? 'peso listo para guardar' : 'pesos listos para guardar'}`;
    }
  }

  function updateRowVisualState(animalId, rawValue) {
    const row = document.querySelector(`[data-pesaje-row="${cssEscapeAttr(animalId)}"]`);
    const msgEl = document.querySelector(`[data-pesaje-msg="${cssEscapeAttr(animalId)}"]`);
    const trimmed = String(rawValue || '').trim();
    const parsed = trimmed !== '' ? parseWeightKg(trimmed) : null;
    const hasError = trimmed !== '' && parsed === null;
    const hasHigh = parsed !== null && parsed > MAX_WEIGHT_WARNING_KG;

    if (row) {
      row.classList.toggle('is-filled', trimmed !== '' && !hasError);
      row.classList.toggle('has-error', hasError);
      row.classList.toggle('is-high', hasHigh);
    }
    if (msgEl) {
      if (hasError) {
        msgEl.textContent = 'Sin separador de miles; máximo 2 decimales (ej. 450 o 450.5)';
        msgEl.className = 'pesajes-row__msg is-error';
        msgEl.hidden = false;
      } else if (hasHigh) {
        msgEl.textContent = 'Peso alto (> 1200 kg): se pedirá confirmar';
        msgEl.className = 'pesajes-row__msg is-warn';
        msgEl.hidden = false;
      } else {
        msgEl.textContent = '';
        msgEl.className = 'pesajes-row__msg';
        msgEl.hidden = true;
      }
    }
  }

  function cssEscapeAttr(str) {
    return String(str || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  }

  async function commitBatchPesajes(records) {
    if (state.isSaving) return;
    state.isSaving = true;
    updateJornadaCountUI();
    try {
      const saved = await DB.putMany('pesajes', records);
      upsertPesajesInMemory(saved);
      clearJornadaDraft();
      state.jornadaNotice = `Se guardaron ${saved.length} ${saved.length === 1 ? 'pesaje' : 'pesajes'} en una transacción segura.`;
      await host.refreshStats();
      host.showToast(`${saved.length} ${saved.length === 1 ? 'pesaje guardado' : 'pesajes guardados'}.`);
      host.rerenderCurrentView(false);
    } catch (err) {
      state.jornadaError = err && err.message ? err.message : 'No se pudieron guardar los pesajes.';
      host.reportError(err, 'Error guardando jornada de pesajes');
      host.rerenderCurrentView(false);
    } finally {
      state.isSaving = false;
      updateJornadaCountUI();
    }
  }

  function handleSaveBatchPesajes() {
    if (state.isSaving) return;
    state.jornadaError = '';
    state.jornadaNotice = '';

    const todayISO = getTodayLocalISO();
    const fecha = String(state.jornadaFecha || '').trim();
    if (!parseCalendarDateParts(fecha)) {
      state.jornadaError = 'Ingrese una fecha válida (AAAA-MM-DD).';
      host.rerenderCurrentView(false);
      return;
    }
    if (fecha > todayISO) {
      state.jornadaError = `La fecha no puede ser futura (máximo hoy: ${formatDateDisplay(todayISO)}).`;
      host.rerenderCurrentView(false);
      return;
    }

    const activeById = new Map();
    getActiveAnimals().forEach((a) => activeById.set(a.id, a));

    const records = [];
    const invalidChapetas = [];
    const highWeights = [];
    const ids = Object.keys(state.draftWeightsByAnimalId);

    for (let i = 0; i < ids.length; i += 1) {
      const animalId = ids[i];
      const raw = String(state.draftWeightsByAnimalId[animalId] || '').trim();
      if (!raw) continue;
      const animal = activeById.get(animalId);
      if (!animal) continue;

      const kg = parseWeightKg(raw);
      if (kg === null) {
        invalidChapetas.push(`#${animal.chapeta}`);
        continue;
      }
      if (kg > MAX_WEIGHT_WARNING_KG) {
        highWeights.push(`#${animal.chapeta} (${kg} kg)`);
      }

      records.push({
        tipo: 'pesaje',
        animal_id: animalId,
        fecha,
        peso_kg: kg,
        etapa: state.jornadaEtapa || '',
        notas: ''
      });
    }

    if (invalidChapetas.length > 0) {
      state.jornadaError = `Revise los pesos inválidos en: ${invalidChapetas.join(', ')}. No use separador de miles y escriba hasta 2 decimales (ej. 450 o 450.5).`;
      host.rerenderCurrentView(false);
      return;
    }

    if (records.length === 0) {
      state.jornadaError = 'Escriba al menos un peso para guardar.';
      host.rerenderCurrentView(false);
      return;
    }

    if (highWeights.length > 0) {
      host.openConfirmModal({
        pushHistory: true,
        unwindBeforeLeave: true,
        title: 'Confirmar pesos mayores a 1200 kg',
        message: `Los siguientes registros superan los 1200 kg: ${highWeights.join(', ')}. ¿Confirma que el peso es correcto?`,
        stayLabel: 'Revisar',
        leaveLabel: 'Confirmar y guardar',
        onLeave: () => {
          commitBatchPesajes(records);
        }
      });
      return;
    }

    commitBatchPesajes(records);
  }

  /* ========================================================================
     Gráfica SVG Ligera y Pestaña "Peso y GDP" en Ficha del Animal
     ======================================================================== */

  function renderWeightChartSVG(stats) {
    if (!stats || stats.count < 2 || stats.distinctDatesCount < 2) {
      return '';
    }

    const pointsData = stats.sorted;
    const width = 360;
    const height = 164;
    const padLeft = 40;
    const padRight = 24;
    const padTop = 24;
    const padBottom = 30;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;

    const firstDate = pointsData[0].fecha;
    const lastDate = pointsData[pointsData.length - 1].fecha;
    const spanDays = Math.max(1, diffCalendarDays(firstDate, lastDate) || 1);

    let minW = Infinity;
    let maxW = -Infinity;
    let minIdx = 0;
    let maxIdx = 0;
    for (let i = 0; i < pointsData.length; i += 1) {
      const w = pointsData[i].peso_kg;
      if (w < minW) {
        minW = w;
        minIdx = i;
      }
      if (w > maxW) {
        maxW = w;
        maxIdx = i;
      }
    }

    const isFlat = Math.abs(maxW - minW) < 0.001;
    const marginW = isFlat ? Math.max(10, minW * 0.05) : (maxW - minW) * 0.14;
    const yMin = Math.max(0, minW - marginW);
    const yMax = maxW + marginW;
    const ySpan = Math.max(1, yMax - yMin);

    const yOfWeight = (w) => (
      isFlat
        ? padTop + plotH / 2
        : padTop + plotH - ((w - yMin) / ySpan) * plotH
    );

    const formatAxisWeight = (val, forceTwo) => {
      if (Number.isInteger(val)) return `${val}`;
      if (forceTwo) return val.toFixed(2).replace(/0$/, '').replace(/\.$/, '');
      return val.toFixed(1).replace(/\.0$/, '');
    };

    const coords = pointsData.map((pt, idx) => {
      const dOff = diffCalendarDays(firstDate, pt.fecha) || 0;
      const x = padLeft + (dOff / spanDays) * plotW;
      const y = yOfWeight(pt.peso_kg);
      return {
        x: Math.round(x * 10) / 10,
        y: Math.round(y * 10) / 10,
        peso: pt.peso_kg,
        fecha: pt.fecha,
        idx
      };
    });

    const polylinePoints = coords.map((c) => `${c.x},${c.y}`).join(' ');
    const labeledIdx = new Set();
    if (coords.length <= 6) {
      coords.forEach((c) => labeledIdx.add(c.idx));
    } else {
      labeledIdx.add(0);
      labeledIdx.add(coords.length - 1);
      labeledIdx.add(minIdx);
      labeledIdx.add(maxIdx);
    }

    const labelsSVG = coords.map((c) => {
      if (!labeledIdx.has(c.idx)) return '';
      const anchor = c.idx === 0 ? 'start' : (c.idx === coords.length - 1 ? 'end' : 'middle');
      const labelY = c.y < padTop + 14 ? c.y + 16 : c.y - 9;
      const textVal = Number.isInteger(c.peso) ? `${c.peso}` : c.peso.toFixed(1).replace(/\.0$/, '');
      return `<text x="${c.x}" y="${labelY}" text-anchor="${anchor}" class="pesajes-chart__val">${esc(textVal)}</text>`;
    }).join('');

    const circlesSVG = coords.map((c) => (
      `<circle cx="${c.x}" cy="${c.y}" r="4.2" class="pesajes-chart__dot"><title>${esc(formatWeightKg(c.peso))} · ${esc(formatDateDisplay(c.fecha))}</title></circle>`
    )).join('');

    let gridYs;
    let axisLabelsSVG;
    if (isFlat) {
      const yMidPos = Math.round((padTop + plotH / 2) * 10) / 10;
      gridYs = [padTop, yMidPos, padTop + plotH];
      const midAxisLabel = formatAxisWeight(minW, false);
      axisLabelsSVG = `<text x="${padLeft - 6}" y="${Math.round((yMidPos + 3.5) * 10) / 10}" text-anchor="end" class="pesajes-chart__axis">${esc(midAxisLabel)}</text>`;
    } else {
      const yMaxPos = Math.round(yOfWeight(maxW) * 10) / 10;
      const yMinPos = Math.round(yOfWeight(minW) * 10) / 10;
      const yMidPos = Math.round(((yMaxPos + yMinPos) / 2) * 10) / 10;
      gridYs = [yMaxPos, yMidPos, yMinPos];
      let maxAxisLabel = formatAxisWeight(maxW, false);
      let minAxisLabel = formatAxisWeight(minW, false);
      if (maxAxisLabel === minAxisLabel) {
        maxAxisLabel = formatAxisWeight(maxW, true);
        minAxisLabel = formatAxisWeight(minW, true);
      }
      axisLabelsSVG = [
        `<text x="${padLeft - 6}" y="${Math.round((yMaxPos + 3.5) * 10) / 10}" text-anchor="end" class="pesajes-chart__axis">${esc(maxAxisLabel)}</text>`,
        `<text x="${padLeft - 6}" y="${Math.round((yMinPos + 3.5) * 10) / 10}" text-anchor="end" class="pesajes-chart__axis">${esc(minAxisLabel)}</text>`
      ].join('');
    }

    const gridLines = gridYs.map((gy) => (
      `<line x1="${padLeft}" y1="${gy}" x2="${width - padRight}" y2="${gy}" class="pesajes-chart__grid"/>`
    )).join('');

    return `
      <div class="pesajes-chart-wrap">
        <div class="pesajes-chart-head">
          <span class="pesajes-chart-head__title">Evolución de peso (kg)</span>
          <span class="pesajes-chart-head__span">${stats.count} pesajes · ${esc(formatDateDisplay(firstDate))} – ${esc(formatDateDisplay(lastDate))}</span>
        </div>
        <svg class="pesajes-chart" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="Gráfica de peso desde ${esc(formatDateDisplay(firstDate))} hasta ${esc(formatDateDisplay(lastDate))}, mínimo ${esc(formatWeightKg(minW))}, máximo ${esc(formatWeightKg(maxW))}">
          ${gridLines}
          ${axisLabelsSVG}
          <polyline points="${polylinePoints}" class="pesajes-chart__line" fill="none"/>
          ${circlesSVG}
          ${labelsSVG}
          <text x="${padLeft}" y="${height - 8}" text-anchor="start" class="pesajes-chart__date">${esc(formatDateDisplay(firstDate))}</text>
          <text x="${width - padRight}" y="${height - 8}" text-anchor="end" class="pesajes-chart__date">${esc(formatDateDisplay(lastDate))}</text>
        </svg>
      </div>
    `;
  }

  function renderFichaPesoFormHTML(animal) {
    const todayISO = getTodayLocalISO();
    const draft = state.fichaDraft || createEmptyFichaDraft();
    const isEdit = Boolean(state.fichaEditingId);

    const etapaOptions = ETAPAS_PESAJE.map((etapa) => (
      `<option value="${esc(etapa)}"${draft.etapa === etapa ? ' selected' : ''}>${esc(getEtapaLabel(etapa))}</option>`
    )).join('');

    return `
      <form id="ficha-peso-form" class="inline-panel pesajes-ficha-form" novalidate>
        <h3 class="inline-panel__title">${isEdit ? 'Editar pesaje' : `Registrar peso para #${esc(animal.chapeta)}`}</h3>
        ${state.fichaError ? `<div class="status-banner status-banner--error" role="alert" style="margin:0 0 10px;">${esc(state.fichaError)}</div>` : ''}
        <div class="form-grid form-grid--two">
          <div class="form-field">
            <label class="form-label" for="ficha-peso-fecha">Fecha</label>
            <input
              type="date"
              id="ficha-peso-fecha"
              name="fecha"
              class="form-input"
              max="${esc(todayISO)}"
              value="${esc(draft.fecha)}"
              required
            >
          </div>
          <div class="form-field">
            <label class="form-label" for="ficha-peso-kg">Peso (kg)</label>
            <input
              type="text"
              id="ficha-peso-kg"
              name="peso_kg"
              class="form-input"
              inputmode="decimal"
              autocomplete="off"
              placeholder="Ej. 345,5"
              value="${esc(draft.peso_kg)}"
              required
            >
          </div>
        </div>

        <div class="form-grid form-grid--two" style="margin-top:8px;">
          <div class="form-field">
            <label class="form-label" for="ficha-peso-etapa">Etapa (opcional)</label>
            <select id="ficha-peso-etapa" name="etapa" class="form-input form-select">
              ${etapaOptions}
            </select>
          </div>
          <div class="form-field">
            <label class="form-label" for="ficha-peso-notas">Notas (opcional)</label>
            <input
              type="text"
              id="ficha-peso-notas"
              name="notas"
              class="form-input"
              maxlength="160"
              placeholder="Ej. En ayunas"
              value="${esc(draft.notas)}"
            >
          </div>
        </div>

        <div class="btn-row">
          <button type="submit" id="btn-ficha-peso-submit" class="btn btn--primary btn--sm"${state.isSaving ? ' disabled' : ''}>
            ${state.isSaving ? 'Guardando…' : (isEdit ? 'Guardar cambios' : 'Guardar peso')}
          </button>
          <button type="button" class="btn btn--secondary btn--sm" data-action="close-ficha-peso-form"${state.isSaving ? ' disabled' : ''}>Cancelar</button>
        </div>
      </form>
    `;
  }

  function isFichaPesoSessionValid(expectedSession, expectedAnimalId) {
    if (state.fichaSession !== expectedSession) return false;
    if (!expectedAnimalId || state.fichaAnimalId !== expectedAnimalId) return false;
    const panel = typeof document !== 'undefined' ? document.getElementById('ficha-tab-panel') : null;
    if (!panel || panel.isConnected === false) return false;
    if (fichaPanelEl && fichaPanelEl !== panel) return false;
    if (typeof panel.querySelector === 'function') {
      const card = panel.querySelector('.pesajes-ficha-card');
      if (!card) return false;
      if (typeof card.getAttribute === 'function') {
        const mountedId = card.getAttribute('data-ficha-animal-id');
        if (mountedId && mountedId !== expectedAnimalId) return false;
      }
    }
    return true;
  }

  function renderAnimalPesoHTML(animal) {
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
        if (isFichaPesoSessionValid(reqSession, targetAnimalId)) {
          refreshFichaPesoPanel(animal);
        }
      }).catch((err) => host.reportError(err, 'Error cargando pesajes del animal'));
      return `
        <div class="field-card ficha-detail-panel pesajes-ficha-card" data-ficha-panel="peso" data-ficha-animal-id="${esc(animal.id)}">
          <p class="form-hint" style="margin:0;">Cargando pesajes…</p>
        </div>
      `;
    }

    const records = state.pesajesByAnimalId.get(animal.id) || [];
    const stats = calculateGDPStats(records);
    const descRecords = stats.sorted.slice().reverse();

    const ultimoPesoVal = stats.lastRecord ? formatWeightKg(stats.lastRecord.peso_kg) : 'Sin datos';
    const ultimoPesoSub = stats.lastRecord ? formatDateDisplay(stats.lastRecord.fecha) : 'Aún no pesado';
    const gdpUltimoText = formatGDP(stats.gdpUltimoTramo);
    const gdpTotalText = formatGDP(stats.gdpTotal);

    const historyHTML = descRecords.length === 0
      ? `<p class="form-hint" style="margin:8px 0 0;">Sin pesajes registrados para <strong>#${esc(animal.chapeta)}</strong>. Use <strong>+ Registrar peso</strong> para agregar el primero.</p>`
      : `
        <ul class="pesajes-history-list">
          ${descRecords.map((rec) => {
            const etapaTag = rec.etapa ? `<span class="meta-pill meta-pill--lote">${esc(rec.etapa)}</span>` : '';
            return `
              <li class="pesajes-history-item">
                <div class="pesajes-history-item__body">
                  <div class="pesajes-history-item__top">
                    <strong class="pesajes-history-item__kg">${esc(formatWeightKg(rec.peso_kg))}</strong>
                    <span class="pesajes-history-item__date">${esc(formatDateDisplay(rec.fecha))}</span>
                    ${etapaTag}
                  </div>
                  ${rec.notas ? `<p class="pesajes-history-item__notes">${esc(rec.notas)}</p>` : ''}
                </div>
                <div class="pesajes-history-item__actions no-print">
                  <button type="button" class="btn btn--secondary btn--sm" data-action="edit-pesaje" data-pesaje-id="${esc(rec.id)}">Editar</button>
                  <button type="button" class="btn btn--danger-outline btn--sm" data-action="delete-pesaje" data-pesaje-id="${esc(rec.id)}"${state.isDeleting ? ' disabled' : ''}>Eliminar</button>
                </div>
              </li>
            `;
          }).join('')}
        </ul>
      `;

    return `
      <div class="field-card ficha-detail-panel pesajes-ficha-card" data-ficha-panel="peso" data-ficha-animal-id="${esc(animal.id)}">
        <div class="ficha-detail-head">
          <h2 class="field-card__title">Peso y GDP</h2>
          <button type="button" class="btn btn--primary btn--sm no-print" data-action="open-ficha-peso-form">+ Registrar peso</button>
        </div>

        ${state.fichaNotice ? `<div class="status-banner status-banner--ok" role="status" style="margin:0 0 10px;">${esc(state.fichaNotice)}</div>` : ''}

        <div class="pesajes-kpi-grid">
          <div class="pesajes-kpi">
            <span class="pesajes-kpi__label">Último peso</span>
            <strong class="pesajes-kpi__val">${esc(ultimoPesoVal)}</strong>
            <span class="pesajes-kpi__sub">${esc(ultimoPesoSub)}</span>
          </div>
          <div class="pesajes-kpi${stats.isNegativeUltimo ? ' pesajes-kpi--danger' : ''}">
            <span class="pesajes-kpi__label">GDP último tramo</span>
            <strong class="pesajes-kpi__val">${esc(gdpUltimoText)}</strong>
            <span class="pesajes-kpi__sub">
              ${stats.isNegativeUltimo
                ? 'Pérdida de peso'
                : (stats.diasUltimoTramo !== null ? `${stats.diasUltimoTramo} d entre pesajes` : 'Requiere 2 fechas')}
            </span>
          </div>
          <div class="pesajes-kpi${stats.isNegativeTotal ? ' pesajes-kpi--danger' : ''}">
            <span class="pesajes-kpi__label">GDP total</span>
            <strong class="pesajes-kpi__val">${esc(gdpTotalText)}</strong>
            <span class="pesajes-kpi__sub">
              ${stats.isNegativeTotal
                ? 'Pérdida acumulada'
                : (stats.diasTotal !== null ? `${stats.diasTotal} d totales` : 'Requiere 3+ pesajes')}
            </span>
          </div>
        </div>

        ${renderWeightChartSVG(stats)}

        ${state.fichaFormOpen ? renderFichaPesoFormHTML(animal) : ''}

        <div class="ficha-subsection">
          <h3 class="ficha-subsection__title">Historial de pesajes (${descRecords.length})</h3>
          ${historyHTML}
        </div>
      </div>
    `;
  }

  function refreshFichaPesoPanel(animal) {
    const panel = typeof document !== 'undefined' ? document.getElementById('ficha-tab-panel') : null;
    if (!panel || !animal) return;
    panel.innerHTML = renderAnimalPesoHTML(animal);
    attachFichaPanelListeners(panel, animal);
  }

  async function commitFichaPeso(animal, recordData) {
    if (state.isSaving) return;
    const reqSession = state.fichaSession;
    const targetAnimalId = animal && animal.id ? animal.id : null;
    const wasEdit = Boolean(state.fichaEditingId);
    state.isSaving = true;
    const submitBtn = typeof document !== 'undefined' ? document.getElementById('btn-ficha-peso-submit') : null;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Guardando…';
    }
    try {
      const saved = await DB.put('pesajes', recordData);
      upsertPesajesInMemory(saved);
      if (state.fichaSession === reqSession && state.fichaAnimalId === targetAnimalId) {
        discardFichaUnsavedChanges();
        state.fichaNotice = wasEdit ? 'Pesaje actualizado.' : 'Pesaje registrado correctamente.';
      }
      await host.refreshStats();
      host.showToast(wasEdit ? 'Pesaje actualizado.' : 'Pesaje registrado.');
      state.isSaving = false;
      if (isFichaPesoSessionValid(reqSession, targetAnimalId)) {
        refreshFichaPesoPanel(animal);
      }
    } catch (err) {
      host.reportError(err, 'Error guardando pesaje del animal');
      state.isSaving = false;
      if (state.fichaSession === reqSession && state.fichaAnimalId === targetAnimalId) {
        state.fichaError = err && err.message ? err.message : 'No se pudo guardar el pesaje.';
        if (isFichaPesoSessionValid(reqSession, targetAnimalId)) {
          refreshFichaPesoPanel(animal);
        }
      }
    } finally {
      state.isSaving = false;
      if (typeof document !== 'undefined') {
        const curBtn = document.getElementById('btn-ficha-peso-submit');
        if (curBtn) curBtn.disabled = false;
        const cancelBtn = typeof document.querySelector === 'function'
          ? document.querySelector('#ficha-peso-form [data-action="close-ficha-peso-form"]')
          : null;
        if (cancelBtn) cancelBtn.disabled = false;
      }
    }
  }

  function syncFichaDraftFromForm(formEl) {
    if (!formEl || !state.fichaDraft) return;
    const fechaInput = formEl.querySelector('#ficha-peso-fecha');
    const kgInput = formEl.querySelector('#ficha-peso-kg');
    const etapaSelect = formEl.querySelector('#ficha-peso-etapa');
    const notasInput = formEl.querySelector('#ficha-peso-notas');
    if (fechaInput) state.fichaDraft.fecha = fechaInput.value;
    if (kgInput) state.fichaDraft.peso_kg = kgInput.value;
    if (etapaSelect) state.fichaDraft.etapa = etapaSelect.value;
    if (notasInput) state.fichaDraft.notas = notasInput.value;
  }

  function handleFichaPesoSubmit(formEl, animal) {
    if (state.isSaving) return;
    syncFichaDraftFromForm(formEl);
    state.fichaError = '';
    state.fichaNotice = '';

    const todayISO = getTodayLocalISO();
    const fecha = String(state.fichaDraft.fecha || '').trim();
    const rawKg = String(state.fichaDraft.peso_kg || '').trim();
    const etapa = String(state.fichaDraft.etapa || '').trim();
    const notas = String(state.fichaDraft.notas || '').trim();

    if (!parseCalendarDateParts(fecha)) {
      state.fichaError = 'Ingrese una fecha válida (AAAA-MM-DD).';
      refreshFichaPesoPanel(animal);
      return;
    }
    if (fecha > todayISO) {
      state.fichaError = `La fecha no puede ser futura (máximo hoy: ${formatDateDisplay(todayISO)}).`;
      refreshFichaPesoPanel(animal);
      return;
    }
    const pesoKg = parseWeightKg(rawKg);
    if (pesoKg === null) {
      state.fichaError = 'Ingrese un peso mayor a 0 sin separador de miles y con hasta 2 decimales (ej. 450 o 450.5).';
      refreshFichaPesoPanel(animal);
      return;
    }

    const recordData = {
      tipo: 'pesaje',
      animal_id: animal.id,
      fecha,
      peso_kg: pesoKg,
      etapa: ETAPAS_PESAJE.includes(etapa) ? etapa : '',
      notas
    };

    if (state.fichaEditingId) {
      const existing = state.pesajes.find((r) => r && r.id === state.fichaEditingId);
      if (existing) {
        recordData.id = existing.id;
        recordData.created_at = existing.created_at;
        recordData.deleted = false;
      }
    }

    if (pesoKg > MAX_WEIGHT_WARNING_KG) {
      host.openConfirmModal({
        pushHistory: true,
        unwindBeforeLeave: true,
        title: 'Confirmar peso mayor a 1200 kg',
        message: `El peso ingresado para #${animal.chapeta} es ${pesoKg} kg. ¿Confirma que es correcto?`,
        stayLabel: 'Revisar',
        leaveLabel: 'Confirmar y guardar',
        onLeave: () => {
          commitFichaPeso(animal, recordData);
        }
      });
      return;
    }

    commitFichaPeso(animal, recordData);
  }

  async function deleteFichaPesaje(animal, pesajeId) {
    if (state.isDeleting || !pesajeId) return;
    const reqSession = state.fichaSession;
    const targetAnimalId = animal && animal.id ? animal.id : null;
    state.isDeleting = true;
    try {
      const deletedRec = await DB.softDelete('pesajes', pesajeId);
      if (deletedRec) {
        upsertPesajesInMemory(deletedRec);
      }
      if (state.fichaSession === reqSession && state.fichaAnimalId === targetAnimalId) {
        if (state.fichaEditingId === pesajeId) {
          discardFichaUnsavedChanges();
        }
        state.fichaNotice = 'Pesaje eliminado del historial.';
      }
      await host.refreshStats();
      host.showToast('Pesaje eliminado.');
      state.isDeleting = false;
      if (isFichaPesoSessionValid(reqSession, targetAnimalId)) {
        refreshFichaPesoPanel(animal);
      }
    } catch (err) {
      host.reportError(err, 'Error eliminando pesaje');
      state.isDeleting = false;
      if (state.fichaSession === reqSession && state.fichaAnimalId === targetAnimalId) {
        state.fichaError = err && err.message ? err.message : 'No se pudo eliminar el pesaje.';
        if (isFichaPesoSessionValid(reqSession, targetAnimalId)) {
          refreshFichaPesoPanel(animal);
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
      const formEl = event.target.closest('#ficha-peso-form');
      if (formEl) {
        syncFichaDraftFromForm(formEl);
      }
    };

    fichaPanelChange = (event) => {
      const formEl = event.target.closest('#ficha-peso-form');
      if (formEl) {
        syncFichaDraftFromForm(formEl);
      }
    };

    fichaPanelSubmit = (event) => {
      const formEl = event.target.closest('#ficha-peso-form');
      if (!formEl) return;
      event.preventDefault();
      handleFichaPesoSubmit(formEl, animal);
    };

    fichaPanelClick = (event) => {
      if (event.target.closest('[data-action="open-ficha-peso-form"]')) {
        const startNew = () => {
          state.fichaFormOpen = true;
          state.fichaEditingId = null;
          state.fichaDraft = createEmptyFichaDraft();
          state.fichaInitialSnapshot = buildFichaDraftSnapshot(state.fichaDraft);
          state.fichaError = '';
          state.fichaNotice = '';
          refreshFichaPesoPanel(animal);
          const input = document.getElementById('ficha-peso-kg');
          if (input && typeof input.focus === 'function') input.focus();
        };
        if (hasFichaUnsavedChanges()) {
          host.openConfirmModal({
            pushHistory: true,
            unwindBeforeLeave: true,
            title: 'Cambios sin guardar',
            message: 'Hay un pesaje en edición sin guardar. ¿Desea descartarlo y registrar uno nuevo?',
            stayLabel: 'Seguir editando',
            leaveLabel: 'Descartar',
            onLeave: startNew
          });
          return;
        }
        startNew();
        return;
      }

      if (event.target.closest('[data-action="close-ficha-peso-form"]')) {
        const closeIt = () => {
          discardFichaUnsavedChanges();
          refreshFichaPesoPanel(animal);
        };
        if (hasFichaUnsavedChanges()) {
          host.openConfirmModal({
            pushHistory: true,
            unwindBeforeLeave: true,
            title: 'Cambios sin guardar',
            message: 'Tiene datos sin guardar en el formulario de peso. ¿Desea descartarlos?',
            stayLabel: 'Seguir editando',
            leaveLabel: 'Descartar',
            onLeave: closeIt
          });
          return;
        }
        closeIt();
        return;
      }

      const editBtn = event.target.closest('[data-action="edit-pesaje"]');
      if (editBtn) {
        const recId = editBtn.getAttribute('data-pesaje-id');
        const target = state.pesajes.find((r) => r && r.id === recId && r.deleted !== true);
        if (!target) return;
        const startEdit = () => {
          state.fichaFormOpen = true;
          state.fichaEditingId = target.id;
          state.fichaDraft = {
            fecha: target.fecha || getTodayLocalISO(),
            peso_kg: formatWeightExact(target.peso_kg),
            etapa: target.etapa || '',
            notas: target.notas || ''
          };
          state.fichaInitialSnapshot = buildFichaDraftSnapshot(state.fichaDraft);
          state.fichaError = '';
          state.fichaNotice = '';
          refreshFichaPesoPanel(animal);
          const input = document.getElementById('ficha-peso-kg');
          if (input && typeof input.focus === 'function') input.focus();
        };
        if (hasFichaUnsavedChanges()) {
          host.openConfirmModal({
            pushHistory: true,
            unwindBeforeLeave: true,
            title: 'Cambios sin guardar',
            message: 'Hay un pesaje sin guardar. ¿Desea descartarlo para editar este otro registro?',
            stayLabel: 'Seguir editando',
            leaveLabel: 'Descartar',
            onLeave: startEdit
          });
          return;
        }
        startEdit();
        return;
      }

      const delBtn = event.target.closest('[data-action="delete-pesaje"]');
      if (delBtn) {
        if (state.isDeleting) return;
        const recId = delBtn.getAttribute('data-pesaje-id');
        const target = state.pesajes.find((r) => r && r.id === recId && r.deleted !== true);
        if (!target) return;
        host.openConfirmModal({
          pushHistory: true,
          unwindBeforeLeave: true,
          title: 'Eliminar pesaje',
          message: `¿Desea eliminar el pesaje de ${formatWeightKg(target.peso_kg)} del ${formatDateDisplay(target.fecha)}?`,
          stayLabel: 'Cancelar',
          leaveLabel: 'Eliminar',
          onLeave: () => {
            deleteFichaPesaje(animal, recId);
          }
        });
      }
    };

    panelEl.addEventListener('click', fichaPanelClick);
    panelEl.addEventListener('submit', fichaPanelSubmit);
    panelEl.addEventListener('input', fichaPanelInput);
    panelEl.addEventListener('change', fichaPanelChange);
  }

  function bindAnimalPesoEvents(panelEl, animal) {
    unbindFichaPanelListeners();
    if (!panelEl || !animal) return;
    state.fichaSession += 1;
    state.fichaAnimalId = animal.id;
    attachFichaPanelListeners(panelEl, animal);
    if (!state.loaded) {
      const reqSession = state.fichaSession;
      const targetAnimalId = animal.id;
      ensureLoaded().then(() => {
        if (isFichaPesoSessionValid(reqSession, targetAnimalId)) {
          refreshFichaPesoPanel(animal);
        }
      }).catch((err) => host.reportError(err, 'Error cargando pesajes del animal'));
    }
  }

  /* ========================================================================
     Contrato del Enrutador (app.js)
     ======================================================================== */

  function init(hostApi) {
    if (hostApi && typeof hostApi === 'object') {
      host = Object.assign({}, host, hostApi);
    }
    if (!state.jornadaFecha) {
      state.jornadaFecha = getTodayLocalISO();
    }
  }

  function match(viewName) {
    return viewName === 'manejo-pesajes';
  }

  function resetOutletListeners() {
    if (searchDebounceTimer) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
    if (delegatedOutletEl) {
      if (activeOutletClick) delegatedOutletEl.removeEventListener('click', activeOutletClick);
      if (activeOutletChange) delegatedOutletEl.removeEventListener('change', activeOutletChange);
      if (activeOutletInput) delegatedOutletEl.removeEventListener('input', activeOutletInput);
    }
    delegatedOutletEl = null;
    activeOutletClick = null;
    activeOutletChange = null;
    activeOutletInput = null;
  }

  function onBeforeEnter() {
    state.jornadaNotice = '';
    state.jornadaError = '';
    if (!state.jornadaFecha) {
      state.jornadaFecha = getTodayLocalISO();
    }
  }

  function renderView(_viewName, _params, outletArg) {
    const outlet = outletArg || (typeof document !== 'undefined' ? document.getElementById('view-outlet') : null);
    if (!outlet) return;
    state.activeView = 'manejo-pesajes';

    if (!state.loaded) {
      outlet.innerHTML = `
        <header class="view-header">
          <span class="view-header__kicker">Manejo y Sanidad</span>
          <h1 class="view-header__title">Pesajes y GDP</h1>
        </header>
        <div class="field-card"><p class="form-hint" style="margin:0;">Cargando pesajes…</p></div>
      `;
      ensureLoaded()
        .then(() => {
          if (state.activeView === 'manejo-pesajes') {
            host.rerenderCurrentView(false);
          }
        })
        .catch((err) => host.reportError(err, 'Error cargando pesajes'));
      return;
    }

    outlet.innerHTML = renderJornadaView();
  }

  function bindViewEvents(_viewName, _params, outletArg) {
    const outlet = outletArg || (typeof document !== 'undefined' ? document.getElementById('view-outlet') : null);
    if (!outlet) return;
    resetOutletListeners();
    delegatedOutletEl = outlet;

    activeOutletInput = (event) => {
      const weightInput = event.target.closest('[data-pesaje-input]');
      if (weightInput) {
        const animalId = weightInput.getAttribute('data-pesaje-input');
        if (!animalId) return;
        const val = weightInput.value;
        if (val.trim() === '') {
          delete state.draftWeightsByAnimalId[animalId];
        } else {
          state.draftWeightsByAnimalId[animalId] = val;
        }
        state.jornadaError = '';
        updateRowVisualState(animalId, val);
        updateJornadaCountUI();
        return;
      }

      if (event.target.id === 'pesajes-search-input') {
        state.searchQuery = event.target.value;
        if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(() => {
          const listEl = document.getElementById('pesajes-animals-list');
          if (listEl && state.activeView === 'manejo-pesajes') {
            listEl.innerHTML = renderJornadaListHTML(getActiveAnimals());
          }
        }, 120);
      }
    };

    activeOutletChange = (event) => {
      if (event.target.id === 'pesajes-jornada-fecha') {
        state.jornadaFecha = event.target.value;
        state.jornadaError = '';
        return;
      }
      if (event.target.id === 'pesajes-jornada-etapa') {
        state.jornadaEtapa = event.target.value;
        return;
      }
      if (event.target.id === 'pesajes-filter-lote') {
        const nextLote = event.target.value;
        const prevLote = state.filterLote;
        if (nextLote === prevLote) return;
        if (hasUnsavedChanges()) {
          host.openConfirmModal({
            pushHistory: true,
            unwindBeforeLeave: true,
            title: 'Cambiar de lote',
            message: 'Hay pesos escritos sin guardar. Si cambia de lote se descartarán.',
            stayLabel: 'Seguir editando',
            leaveLabel: 'Descartar y cambiar',
            onStay: () => {
              const sel = document.getElementById('pesajes-filter-lote');
              if (sel) sel.value = prevLote;
            },
            onLeave: () => {
              clearJornadaDraft();
              state.filterLote = nextLote;
              host.rerenderCurrentView(false);
            }
          });
          return;
        }
        state.filterLote = nextLote;
        const listEl = document.getElementById('pesajes-animals-list');
        if (listEl) {
          listEl.innerHTML = renderJornadaListHTML(getActiveAnimals());
        }
      }
    };

    activeOutletClick = (event) => {
      if (event.target.closest('#btn-pesajes-save-batch')) {
        handleSaveBatchPesajes();
        return;
      }

      if (event.target.closest('#btn-pesajes-clear')) {
        if (getDraftEntriesCount() === 0 || state.isSaving) return;
        host.openConfirmModal({
          pushHistory: true,
          unwindBeforeLeave: true,
          title: 'Limpiar pesos escritos',
          message: '¿Desea borrar todos los pesos que aún no ha guardado?',
          stayLabel: 'Cancelar',
          leaveLabel: 'Limpiar',
          onLeave: () => {
            clearJornadaDraft();
            host.rerenderCurrentView(false);
          }
        });
        return;
      }

      if (event.target.closest('[data-action="pesajes-goto-hato"]')) {
        host.navigateToView('hato-lista');
      }
    };

    outlet.addEventListener('input', activeOutletInput);
    outlet.addEventListener('change', activeOutletChange);
    outlet.addEventListener('click', activeOutletClick);
  }

  function teardown() {
    state.fichaSession += 1;
    resetOutletListeners();
    unbindFichaPanelListeners();
    state.activeView = null;
  }

  global.CG_PESAJES = Object.freeze({
    id: 'pesajes',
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

    // Integración con hato-ficha
    renderAnimalPesoHTML,
    bindAnimalPesoEvents,
    hasFichaUnsavedChanges,
    discardFichaUnsavedChanges,
    resetFichaState,

    // Utilidades puras y constantes
    ETAPAS_PESAJE,
    MAX_WEIGHT_WARNING_KG,
    getTodayLocalISO,
    parseCalendarDateParts,
    diffCalendarDays,
    parseWeightKg,
    calculateGDPStats,
    formatGDP,
    reloadFromDB
  });
})(window);
