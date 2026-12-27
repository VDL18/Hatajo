/**
 * Hatajo (Control Ganadero) — Módulo de Protocolos IATF por lote
 * Creación con presets editables, pre-chequeo de candados y ejecución en manga.
 * Cero dependencias externas · ES6+ estándar · Rutas estrictamente relativas
 */
(function (global) {
  'use strict';

  const DB = global.CG_DB;
  const TERMO = global.CG_TERMO;
  const ANALYTICS = global.CG_REPRO_ANALYTICS;

  if (!DB) {
    throw new Error('El módulo CG_DB no está disponible para IATF.');
  }
  if (!TERMO) {
    throw new Error('El módulo CG_TERMO no está disponible para IATF.');
  }
  if (!ANALYTICS) {
    throw new Error('El módulo CG_REPRO_ANALYTICS no está disponible para IATF.');
  }

  /* ========================================================================
     Estado Interno y Puente con reproduccion.js
     ======================================================================== */

  let bridge = {
    getRecords: () => [],
    getAnimals: () => [],
    getAnimalsById: () => new Map(),
    getLotesList: () => [],
    getReproConfig: () => DB.normalizeReproConfig(DB.DEFAULT_REPRO_CONFIG),
    getOperadorNombre: () => '',
    evaluateReproLocks: () => ({ locks: [], hasBlock: false, hasRed: false, hasYellow: false, hasInfo: false }),
    deriveFemaleReproState: () => null,
    reloadAll: async () => {},
    closePanel: () => {},
    confirmDiscardIfDirty: (fn) => fn(),
    rerender: () => {},
    setNotice: () => {},
    openExecPanel: () => {},
    host: {
      openConfirmModal: () => {},
      showToast: () => {},
      reportError: (err, ctx) => console.error(ctx, err),
      escapeHTML: (v) => String(v === null || typeof v === 'undefined' ? '' : v)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;'),
      refreshStats: async () => {}
    }
  };

  const state = {
    formDraft: null,
    formInitialSnapshot: '',
    execState: null,
    showClosedProtocols: false,
    isSaving: false,
    isDeleting: false,
    formError: '',
    execError: '',
    selectionSearchQuery: ''
  };

  let selectionSearchTimer = null;
  let execSearchTimer = null;

  /* ========================================================================
     Utilidades
     ======================================================================== */

  const SIN_LOTE_TOKEN = ANALYTICS.SIN_LOTE_TOKEN || '__SIN_LOTE__';

  function esc(val) {
    return bridge.host.escapeHTML(val);
  }

  function sanitizePajillasUsadas(raw) {
    if (typeof raw === 'boolean' || raw === null || typeof raw === 'undefined') {
      return 1;
    }
    if (typeof raw === 'string' && raw.trim() === '') {
      return 1;
    }
    const parsed = Number(raw);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 2) {
      return parsed;
    }
    return 1;
  }

  function formatProtocolLoteLabel(rawLote) {
    const clean = String(rawLote || '').trim();
    if (!clean || clean === 'Todos') return 'Varios lotes';
    if (clean === SIN_LOTE_TOKEN) return 'Sin lote asignado';
    return clean;
  }

  function buildCleanLotesOptions(rawList, selectedLote) {
    const out = [];
    const seen = new Set();
    const pushClean = (val) => {
      const clean = String(val || '').trim();
      if (!clean || clean === 'Todos' || clean === SIN_LOTE_TOKEN) return;
      const norm = ANALYTICS.normalizeSearchText(clean);
      if (seen.has(norm)) return;
      seen.add(norm);
      out.push(clean);
    };
    (Array.isArray(rawList) ? rawList : []).forEach(pushClean);
    pushClean(selectedLote);
    return out;
  }

  function getTermoLotes() {
    return typeof TERMO.getLotes === 'function' ? TERMO.getLotes() : [];
  }

  function getTermoMovimientos() {
    return typeof TERMO.getMovimientos === 'function' ? TERMO.getMovimientos() : [];
  }

  function getPresetById(presetId) {
    return ANALYTICS.IATF_PRESETS.find((p) => p.id === presetId) || ANALYTICS.IATF_PRESETS[0];
  }

  function clonePresetSteps(presetId) {
    const preset = getPresetById(presetId);
    return preset.pasos.map((s) => ({
      dia: s.dia,
      titulo: s.titulo,
      detalle: s.detalle,
      es_iatf: Boolean(s.es_iatf)
    }));
  }

  function getLoteStockInfo(lotePajillaId) {
    const lotes = getTermoLotes();
    const movs = getTermoMovimientos();
    const lote = lotes.find((l) => l.id === lotePajillaId) || null;
    const stock = lote ? TERMO.calculateLoteStock(lote, movs) : 0;
    return { lote, stock, lotes, movs };
  }

  function getReproductiveFemalesForLote(loteFilter) {
    const animals = bridge.getAnimals();
    return animals
      .filter((a) => ANALYTICS.isReproductiveFemale(a) && ANALYTICS.matchesLoteFilter(a.lote, loteFilter))
      .slice()
      .sort((a, b) => String(a.chapeta || '').localeCompare(String(b.chapeta || ''), 'es-CO', { numeric: true, sensitivity: 'base' }));
  }

  function precheckFemaleForIatf(female, semenLote, currentStock, eventFecha) {
    const records = bridge.getRecords();
    const animalsById = bridge.getAnimalsById();
    const reproConfig = bridge.getReproConfig();
    const today = ANALYTICS.getTodayLocalISO();
    const evalRes = bridge.evaluateReproLocks({
      kind: 'ia',
      female,
      semenLote: semenLote || null,
      pajillasUsadas: 1,
      currentStock: Number.isFinite(Number(currentStock)) ? currentStock : 0,
      eventFecha: ANALYTICS.parseLocalDateParts(eventFecha) ? eventFecha : today,
      animalsById,
      reproRecords: records,
      reproConfig,
      todayISO: today
    });
    const locks = Array.isArray(evalRes && evalRes.locks)
      ? evalRes.locks.filter((l) => l && l.id !== 'stock_insuficiente' && l.id !== 'parentesco_incompleto')
      : [];
    const isPrenada = locks.some((l) => l.id === 'prenada');
    return {
      isPrenada,
      locks,
      hasRed: locks.some((l) => l.level === 'red'),
      hasYellow: locks.some((l) => l.level === 'yellow'),
      fullEval: evalRes
    };
  }

  function computeDefaultSelectedIds(loteFilter, semenLoteId, fechaD0) {
    const { lote, stock } = getLoteStockInfo(semenLoteId);
    const candidates = getReproductiveFemalesForLote(loteFilter);
    return candidates
      .filter((f) => !precheckFemaleForIatf(f, lote, stock, fechaD0).isPrenada)
      .map((f) => f.id);
  }

  function getProtocolById(protocoloId) {
    if (!protocoloId) return null;
    return bridge.getRecords().find((r) => (
      r &&
      r.deleted !== true &&
      r.tipo === 'protocolo_iatf' &&
      r.id === protocoloId
    )) || null;
  }

  function sortStepListIndices(pasos) {
    return pasos.map((p, idx) => ({ p, idx })).sort((a, b) => {
      const da = Number(a.p.dia) || 0;
      const db = Number(b.p.dia) || 0;
      if (da !== db) return da - db;
      return a.idx - b.idx;
    });
  }

  function buildFormSnapshot(draft) {
    if (!draft) return '';
    return JSON.stringify(draft);
  }

  function buildExecDirtySnapshot(ex) {
    if (!ex) return '';
    const customPart = ex.customIaAnimalId && ex.customIaDraft
      ? {
          animal_id: ex.customIaAnimalId,
          lote_pajilla_id: ex.customIaDraft.lote_pajilla_id,
          pajillas_usadas: ex.customIaDraft.pajillas_usadas,
          condicion_corporal: ex.customIaDraft.condicion_corporal,
          notas: ex.customIaDraft.notas
        }
      : null;
    return JSON.stringify({
      activeStepIndex: ex.activeStepIndex,
      fechaEjecucion: ex.fechaEjecucion,
      aplicadasIds: Array.isArray(ex.aplicadasIds) ? ex.aplicadasIds.slice().sort() : [],
      excluidas: Array.isArray(ex.excluidas) ? ex.excluidas.map((e) => `${e.animal_id}|${e.motivo}|${e.dia}|${e.fecha}`).sort() : [],
      customPart
    });
  }

  /* ========================================================================
     Ciclo de Vida de Borradores (Creación y Ejecución)
     ======================================================================== */

  function createDraft() {
    const today = ANALYTICS.getTodayLocalISO();
    const { lote, lotes, movs } = (() => {
      const ls = getTermoLotes();
      const ms = getTermoMovimientos();
      const firstAvail = ls.find((l) => TERMO.calculateLoteStock(l, ms) >= 1) || ls[0] || null;
      return { lote: firstAvail, lotes: ls, movs: ms };
    })();
    const lotesList = bridge.getLotesList();
    const initialLote = lotesList[0] || 'Todos';
    const semenId = lote ? lote.id : '';
    const preset = getPresetById('convencional');

    const draft = {
      preset_id: preset.id,
      nombre: `IATF ${initialLote === 'Todos' ? 'Hato' : initialLote} ${ANALYTICS.formatDateShort(today)}`,
      lote: initialLote,
      fecha: today,
      lote_pajilla_default_id: semenId,
      inseminador_default: bridge.getOperadorNombre() || '',
      notas: '',
      pasos: clonePresetSteps(preset.id),
      hembras_ids: computeDefaultSelectedIds(initialLote, semenId, today)
    };
    state.formDraft = draft;
    state.formInitialSnapshot = buildFormSnapshot(draft);
    state.formError = '';
    state.selectionSearchQuery = '';
    state.execState = null;
    void lotes;
    void movs;
    return draft;
  }

  function analyzeExecProtocol(proto, ex, todayISO) {
    const today = todayISO || ANALYTICS.getTodayLocalISO();
    const rawStep = Array.isArray(proto.pasos) ? proto.pasos[ex.activeStepIndex] : null;
    const protoForAnalysis = (rawStep && rawStep.es_iatf)
      ? proto
      : Object.assign({}, proto, { excluidas: ex.excluidas });
    return ANALYTICS.analyzeIatfProtocol(protoForAnalysis, bridge.getRecords(), today, bridge.getAnimalsById());
  }

  function initExecState(protocoloId, preferredStepIndex = null) {
    const proto = getProtocolById(protocoloId);
    if (!proto) {
      state.execState = null;
      return null;
    }
    const today = ANALYTICS.getTodayLocalISO();
    const records = bridge.getRecords();
    const analysis = ANALYTICS.analyzeIatfProtocol(proto, records, today, bridge.getAnimalsById());
    let stepIdx = 0;
    if (
      typeof preferredStepIndex === 'number' &&
      Number.isInteger(preferredStepIndex) &&
      preferredStepIndex >= 0 &&
      preferredStepIndex < analysis.stepsMeta.length
    ) {
      stepIdx = preferredStepIndex;
    } else if (analysis.nextStep) {
      stepIdx = analysis.nextStep.index;
    } else if (analysis.iatfStep) {
      stepIdx = analysis.iatfStep.index;
    }

    const stepObj = Array.isArray(proto.pasos) ? proto.pasos[stepIdx] : null;
    const appliedRaw = stepObj && Array.isArray(stepObj.hembras_aplicadas_ids)
      ? stepObj.hembras_aplicadas_ids.filter((id) => typeof id === 'string' && id.trim() !== '')
      : [];
    const { lote, lotes, movs } = getLoteStockInfo(proto.lote_pajilla_default_id || '');
    const defaultSemenId = lote
      ? lote.id
      : ((lotes.find((l) => TERMO.calculateLoteStock(l, movs) >= 1) || lotes[0] || {}).id || '');

    const ex = {
      protocoloId: proto.id,
      activeStepIndex: stepIdx,
      fechaEjecucion: (stepObj && stepObj.ejecutado_fecha && ANALYTICS.parseLocalDateParts(stepObj.ejecutado_fecha))
        ? stepObj.ejecutado_fecha
        : today,
      aplicadasIds: appliedRaw.slice(),
      excluidas: Array.isArray(proto.excluidas)
        ? proto.excluidas.map((e) => Object.assign({}, e))
        : [],
      searchQuery: '',
      d10Filter: 'pendientes',
      d10Fecha: today,
      d10LotePajillaId: defaultSemenId,
      d10Inseminador: proto.inseminador_default || bridge.getOperadorNombre() || '',
      customIaAnimalId: null,
      customIaDraft: null,
      excludingAnimalId: null,
      excludeMotivo: ANALYTICS.IATF_EXCLUSION_MOTIVOS[0],
      excludeOtroTexto: '',
      showExcludedList: false,
      initialSnapshot: ''
    };
    ex.initialSnapshot = buildExecDirtySnapshot(ex);
    state.execState = ex;
    state.execError = '';
    state.formDraft = null;
    state.formInitialSnapshot = '';
    return ex;
  }

  function hasUnsavedChanges(activePanel) {
    if (activePanel === 'iatf-form' && state.formDraft) {
      return buildFormSnapshot(state.formDraft) !== state.formInitialSnapshot;
    }
    if (activePanel === 'iatf-exec' && state.execState) {
      return buildExecDirtySnapshot(state.execState) !== state.execState.initialSnapshot;
    }
    return false;
  }

  function discardUnsavedChanges() {
    state.formDraft = null;
    state.formInitialSnapshot = '';
    state.execState = null;
    state.formError = '';
    state.execError = '';
    state.selectionSearchQuery = '';
  }

  function clearTimers() {
    if (selectionSearchTimer) {
      clearTimeout(selectionSearchTimer);
      selectionSearchTimer = null;
    }
    if (execSearchTimer) {
      clearTimeout(execSearchTimer);
      execSearchTimer = null;
    }
  }

  /* ========================================================================
     Renderizado: Lista de Protocolos en Servicios e IA
     ======================================================================== */

  function renderProtocolCardHTML(proto, isClosed) {
    const today = ANALYTICS.getTodayLocalISO();
    const analysis = ANALYTICS.analyzeIatfProtocol(proto, bridge.getRecords(), today, bridge.getAnimalsById());
    const nextStep = analysis.nextStep;
    const statusPill = isClosed
      ? {
          cls: proto.estado === 'completado' ? 'repro-pill--ok' : 'repro-pill--muted',
          text: proto.estado === 'completado' ? 'Completado' : 'Cancelado'
        }
      : nextStep
        ? {
            cls: nextStep.statusCode === 'overdue'
              ? 'repro-pill--danger'
              : nextStep.statusCode === 'today'
                ? 'repro-pill--warn'
                : 'repro-pill--info',
            text: nextStep.statusLabel
          }
        : { cls: 'repro-pill--ok', text: 'Pasos listos' };

    const stepsHTML = analysis.stepsMeta.map((s) => {
      const cls = s.isDone
        ? 'iatf-step-chip is-done'
        : s.statusCode === 'overdue'
          ? 'iatf-step-chip is-overdue'
          : s.statusCode === 'today'
            ? 'iatf-step-chip is-today'
            : 'iatf-step-chip';
      return `
        <button
          type="button"
          class="${cls}"
          data-iatf-open="${esc(proto.id)}"
          data-iatf-step="${s.index}"
          title="${esc(s.titulo)}"
        >
          <strong>D${s.dia}${s.es_iatf ? ' · IA' : ''}</strong>
          <span>${s.doneCount}/${s.totalCount}</span>
        </button>
      `;
    }).join('');

    const summaryLine = nextStep
      ? `Próximo: D${nextStep.dia} ${nextStep.titulo} · ${ANALYTICS.formatDateDisplay(nextStep.scheduledDate)} (${nextStep.doneCount}/${nextStep.totalCount})`
      : `Inseminadas: ${analysis.totalInseminated}/${analysis.totalEligible}`;

    return `
      <article class="iatf-card${isClosed ? ' iatf-card--closed' : ''}">
        <div class="iatf-card__head">
          <div class="iatf-card__title-wrap">
            <div class="iatf-card__title-row">
              <strong class="iatf-card__title">${esc(proto.nombre || 'Protocolo IATF')}</strong>
              <span class="repro-pill ${statusPill.cls}">${esc(statusPill.text)}</span>
            </div>
            <p class="iatf-card__meta">
              ${esc(formatProtocolLoteLabel(proto.lote))}
              · D0: ${esc(ANALYTICS.formatDateShort(proto.fecha))}
              · ${analysis.totalEligible} elegibles${analysis.totalExcluded > 0 ? ` · ${analysis.totalExcluded} excl.` : ''}
            </p>
            <p class="iatf-card__next">${esc(summaryLine)}</p>
          </div>
        </div>
        <div class="iatf-step-strip">${stepsHTML}</div>
        <div class="iatf-card__actions">
          <button
            type="button"
            class="btn ${isClosed ? 'btn--secondary' : 'btn--primary'} btn--sm"
            data-iatf-open="${esc(proto.id)}"
            data-iatf-step="${nextStep ? nextStep.index : (analysis.iatfStep ? analysis.iatfStep.index : 0)}"
          >
            ${isClosed ? 'Ver detalle' : 'Trabajar en manga'}
          </button>
          <button
            type="button"
            class="btn btn--danger-outline btn--sm"
            data-iatf-delete="${esc(proto.id)}"
            ${state.isDeleting ? 'disabled' : ''}
          >
            Eliminar
          </button>
        </div>
      </article>
    `;
  }

  function renderSectionHTML() {
    const allProtos = bridge.getRecords()
      .filter((r) => r && r.deleted !== true && r.tipo === 'protocolo_iatf')
      .slice()
      .sort((a, b) => String(b.fecha || '').localeCompare(String(a.fecha || '')));
    const activeProtos = allProtos.filter((p) => (p.estado || 'activo') === 'activo');
    const closedProtos = allProtos.filter((p) => (p.estado || 'activo') !== 'activo');

    if (activeProtos.length === 0 && closedProtos.length === 0) {
      return `
        <section id="repro-iatf-section" class="field-card iatf-section-card">
          <div class="iatf-section-head">
            <div>
              <h3 class="field-card__title">Protocolos IATF por lote</h3>
              <p class="form-hint" style="margin:2px 0 0;">Sincronice un lote con presets editables (D0–D8–D10 o corto D0–D7–D9).</p>
            </div>
            <button type="button" class="btn btn--earth btn--sm" data-open-panel="iatf-form">+ Nuevo</button>
          </div>
        </section>
      `;
    }

    return `
      <section id="repro-iatf-section" class="field-card iatf-section-card">
        <div class="iatf-section-head">
          <div>
            <h3 class="field-card__title">Protocolos IATF activos (${activeProtos.length})</h3>
            <p class="form-hint" style="margin:2px 0 0;">Toque un paso o "Trabajar en manga" para registrar avance o inseminar.</p>
          </div>
          <button type="button" class="btn btn--earth btn--sm" data-open-panel="iatf-form">+ Nuevo</button>
        </div>

        ${activeProtos.length > 0 ? `
          <div class="iatf-cards-list">
            ${activeProtos.map((p) => renderProtocolCardHTML(p, false)).join('')}
          </div>
        ` : '<p class="form-hint" style="margin-top:8px;">No hay protocolos IATF activos en curso.</p>'}

        ${closedProtos.length > 0 ? `
          <div class="iatf-closed-wrap">
            <button
              type="button"
              class="iatf-closed-toggle"
              data-iatf-toggle-closed="1"
              aria-expanded="${state.showClosedProtocols ? 'true' : 'false'}"
            >
              <span>Protocolos completados / cancelados (${closedProtos.length})</span>
              <span>${state.showClosedProtocols ? '▲' : '▼'}</span>
            </button>
            ${state.showClosedProtocols ? `
              <div class="iatf-cards-list" style="margin-top:8px;">
                ${closedProtos.map((p) => renderProtocolCardHTML(p, true)).join('')}
              </div>
            ` : ''}
          </div>
        ` : ''}
      </section>
    `;
  }

  /* ========================================================================
     Renderizado: Formulario de Creación de Protocolo
     ======================================================================== */

  function renderCreateFemaleListInner(draft) {
    const { lote, stock } = getLoteStockInfo(draft.lote_pajilla_default_id);
    const candidates = getReproductiveFemalesForLote(draft.lote);
    const q = ANALYTICS.normalizeSearchText(state.selectionSearchQuery);
    const selectedSet = new Set(Array.isArray(draft.hembras_ids) ? draft.hembras_ids : []);
    const filtered = candidates.filter((f) => {
      if (!q) return true;
      const hay = ANALYTICS.normalizeSearchText([f.chapeta, f.nombre, f.categoria, f.lote].filter(Boolean).join(' '));
      return hay.includes(q);
    });

    if (candidates.length === 0) {
      return '<p class="form-hint repro-picker__empty">No hay vacas ni novillas activas en este lote.</p>';
    }
    if (filtered.length === 0) {
      return '<p class="form-hint repro-picker__empty">Sin coincidencias con la búsqueda.</p>';
    }

    return filtered.map((f) => {
      const checked = selectedSet.has(f.id);
      const check = precheckFemaleForIatf(f, lote, stock, draft.fecha);
      const badges = [];
      if (check.isPrenada) {
        badges.push('<span class="repro-pill repro-pill--danger">Preñada · Riesgo aborto PGF</span>');
      }
      check.locks.forEach((lk) => {
        if (lk.id === 'prenada') return;
        const cls = lk.level === 'red' ? 'repro-pill--danger' : 'repro-pill--warn';
        badges.push(`<span class="repro-pill ${cls}">${esc(lk.title)}</span>`);
      });

      const rowCls = [
        'bulk-row',
        'iatf-select-row',
        checked ? 'is-selected' : '',
        check.isPrenada ? 'iatf-select-row--danger' : (check.hasRed ? 'iatf-select-row--danger' : (check.hasYellow ? 'iatf-select-row--warn' : ''))
      ].filter(Boolean).join(' ');

      return `
        <label class="${rowCls}">
          <input type="checkbox" class="bulk-row__check" data-iatf-pick-female="1" value="${esc(f.id)}"${checked ? ' checked' : ''}>
          <span class="bulk-row__info">
            <span class="bulk-row__title">
              <strong>${esc(ANALYTICS.formatAnimalLabel(f))}</strong>
              <span class="iatf-cat-meta">${esc(f.categoria || 'Hembra')}${f.lote ? ` · ${esc(f.lote)}` : ''}</span>
            </span>
            ${badges.length > 0 ? `<span class="iatf-lock-badges">${badges.join('')}</span>` : ''}
          </span>
        </label>
      `;
    }).join('');
  }

  function renderStockBannerHTML(selectedCount, semenLoteId) {
    const { lote, stock } = getLoteStockInfo(semenLoteId);
    if (!lote) {
      return `
        <div class="repro-lock repro-lock--info" role="status" style="margin-top:8px;">
          <p class="repro-lock__msg">Sin lote de pajillas por defecto seleccionado (puede definirlo al inseminar en manga).</p>
        </div>
      `;
    }
    const enough = stock >= selectedCount;
    const cls = enough ? 'repro-linked-note' : 'repro-lock repro-lock--red';
    return `
      <div class="${cls}" role="${enough ? 'status' : 'alert'}" style="margin-top:8px;">
        <strong>Stock termo ("${esc(lote.toro_nombre || 'Toro')}"):</strong>
        ${stock} pajilla(s) disponibles frente a ${selectedCount} hembra(s) seleccionada(s).
        ${enough ? '' : ` Faltan ${selectedCount - stock} pajilla(s) para cubrir 1 dosis por hembra.`}
      </div>
    `;
  }

  function renderCreatePanelHTML() {
    if (!state.formDraft) createDraft();
    const d = state.formDraft;
    const realLotes = buildCleanLotesOptions(bridge.getLotesList(), d.lote);
    const { lotes, movs } = getLoteStockInfo(d.lote_pajilla_default_id);
    const selectedCount = Array.isArray(d.hembras_ids) ? d.hembras_ids.length : 0;

    return `
      <form id="form-iatf-create" class="field-card field-card--highlight repro-form-card" novalidate>
        <h3 class="inline-panel__title">Nuevo protocolo IATF por lote</h3>
        <p class="form-hint">Solo muestra hembras activas en categorías reproductivas (Vaca y Novilla). Las preñadas quedan desmarcadas por defecto.</p>
        ${state.formError ? `<div class="status-banner status-banner--error" role="alert" style="margin:8px 0;">${esc(state.formError)}</div>` : ''}

        <div class="form-field" style="margin-top:8px;">
          <span class="form-label">Plantilla editable</span>
          <div class="iatf-preset-grid">
            ${ANALYTICS.IATF_PRESETS.map((preset) => {
              const active = d.preset_id === preset.id;
              return `
                <button
                  type="button"
                  class="repro-preset-btn${active ? ' is-active' : ''}"
                  data-iatf-preset="${esc(preset.id)}"
                  aria-pressed="${active ? 'true' : 'false'}"
                >
                  <strong>${esc(preset.label)}</strong>
                  <span>${esc(preset.shortLabel)}</span>
                </button>
              `;
            }).join('')}
          </div>
        </div>

        <div class="form-grid form-grid--two" style="margin-top:10px;">
          <div class="form-field">
            <label class="form-label" for="iatf-nombre">Nombre del protocolo *</label>
            <input type="text" id="iatf-nombre" class="form-input" maxlength="90" value="${esc(d.nombre)}" placeholder="Ej. IATF Novillas Lote 1" required>
          </div>
          <div class="form-field">
            <label class="form-label" for="iatf-fecha">Fecha Día 0 *</label>
            <input type="date" id="iatf-fecha" class="form-input" value="${esc(d.fecha)}" required>
          </div>
        </div>

        <div class="form-grid form-grid--two" style="margin-top:10px;">
          <div class="form-field">
            <label class="form-label" for="iatf-lote">Lote</label>
            <select id="iatf-lote" class="form-input form-select">
              <option value="Todos"${d.lote === 'Todos' ? ' selected' : ''}>Todos los lotes</option>
              ${realLotes.map((l) => `<option value="${esc(l)}"${d.lote === l ? ' selected' : ''}>${esc(l)}</option>`).join('')}
              <option value="${esc(SIN_LOTE_TOKEN)}"${d.lote === SIN_LOTE_TOKEN ? ' selected' : ''}>Sin lote asignado</option>
            </select>
          </div>
          <div class="form-field">
            <label class="form-label" for="iatf-inseminador">Inseminador por defecto</label>
            <input type="text" id="iatf-inseminador" class="form-input" maxlength="80" value="${esc(d.inseminador_default)}" placeholder="Nombre del técnico">
          </div>
        </div>

        <div class="form-field" style="margin-top:10px;">
          <label class="form-label" for="iatf-pajilla-default">Lote de pajillas por defecto (termo)</label>
          <select id="iatf-pajilla-default" class="form-input form-select">
            <option value="">Definir luego en manga…</option>
            ${lotes.map((l) => {
              const st = TERMO.calculateLoteStock(l, movs);
              const lbl = `${l.toro_nombre || 'Sin nombre'}${l.toro_codigo ? ` (${l.toro_codigo})` : ''} · C${l.canastilla || '-'} · Stock: ${st}`;
              return `<option value="${esc(l.id)}"${d.lote_pajilla_default_id === l.id ? ' selected' : ''}>${esc(lbl)}</option>`;
            }).join('')}
          </select>
          <div id="iatf-stock-banner">${renderStockBannerHTML(selectedCount, d.lote_pajilla_default_id)}</div>
        </div>

        <div class="form-field" style="margin-top:12px;">
          <div class="repro-check-header">
            <span class="form-label" style="margin:0;">Cronograma de pasos (${d.pasos.length})</span>
            <button type="button" class="btn-link" data-iatf-add-step="1">+ Agregar paso</button>
          </div>
          <div class="iatf-steps-editor">
            ${d.pasos.map((step, idx) => {
              const scheduled = d.fecha ? ANALYTICS.addCalendarDays(d.fecha, step.dia) : '';
              return `
                <div class="iatf-step-edit-row" data-iatf-step-row="${idx}">
                  <div class="iatf-step-edit-top">
                    <div class="iatf-step-day-wrap">
                      <label class="form-label" for="iatf-step-dia-${idx}">Día</label>
                      <input type="number" id="iatf-step-dia-${idx}" class="form-input form-input--compact" inputmode="numeric" min="0" max="60" value="${esc(step.dia)}" data-iatf-step-field="dia" data-step-idx="${idx}">
                    </div>
                    <div class="iatf-step-date-badge" data-iatf-step-date="${idx}">
                      ${esc(scheduled ? ANALYTICS.formatDateDisplay(scheduled) : '—')}
                    </div>
                    <label class="iatf-step-iatf-flag">
                      <input type="radio" name="iatf_step_es_iatf" value="${idx}"${step.es_iatf ? ' checked' : ''} data-iatf-step-es-iatf="${idx}">
                      <span>Paso IATF</span>
                    </label>
                    ${d.pasos.length > 2 ? `<button type="button" class="btn-link iatf-step-rm" data-iatf-remove-step="${idx}" aria-label="Quitar paso">Quitar</button>` : ''}
                  </div>
                  <div class="form-grid form-grid--two" style="margin-top:6px;">
                    <input type="text" class="form-input form-input--compact" maxlength="80" placeholder="Título del paso" value="${esc(step.titulo)}" data-iatf-step-field="titulo" data-step-idx="${idx}">
                    <input type="text" class="form-input form-input--compact" maxlength="160" placeholder="Detalle / dosis (opcional)" value="${esc(step.detalle)}" data-iatf-step-field="detalle" data-step-idx="${idx}">
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>

        <div class="form-field" style="margin-top:12px;">
          <div class="repro-check-header">
            <span class="form-label" style="margin:0;">Hembras del protocolo (<span id="iatf-selected-count">${selectedCount}</span>)</span>
            <div class="repro-mini-btns">
              <button type="button" class="btn-link" data-iatf-select-eligible="1">Elegibles</button>
              <button type="button" class="btn-link" data-iatf-select-none="1">Ninguna</button>
            </div>
          </div>
          <input type="search" id="iatf-create-search" class="form-input form-input--compact" placeholder="Filtrar por chapeta o nombre…" value="${esc(state.selectionSearchQuery)}" autocomplete="off">
          <div id="iatf-create-females-list" class="bulk-list repro-check-list" style="margin-top:6px;">
            ${renderCreateFemaleListInner(d)}
          </div>
        </div>

        <div class="form-field" style="margin-top:10px;">
          <label class="form-label" for="iatf-notas">Notas (opcional)</label>
          <textarea id="iatf-notas" class="form-input form-textarea termo-textarea--compact" maxlength="240" placeholder="Observaciones del protocolo o potrero…">${esc(d.notas)}</textarea>
        </div>

        <div class="btn-row">
          <button type="submit" id="btn-save-iatf-create" class="btn btn--primary"${state.isSaving ? ' disabled' : ''}>
            ${state.isSaving ? 'Guardando…' : 'Crear protocolo IATF'}
          </button>
          <button type="button" class="btn btn--secondary" data-action="repro-cancel-panel">Cancelar</button>
        </div>
      </form>
    `;
  }

  /* ========================================================================
     Renderizado: Ejecución en Manga (Pasos intermedios y D10 IATF)
     ======================================================================== */

  function renderExcludedListHTML(proto, ex, isActiveProtocol) {
    if (!Array.isArray(ex.excluidas) || ex.excluidas.length === 0) return '';
    const animalsById = bridge.getAnimalsById();
    return `
      <div class="iatf-closed-wrap" style="margin-top:10px;">
        <button
          type="button"
          class="iatf-closed-toggle"
          data-iatf-toggle-excluded="1"
          aria-expanded="${ex.showExcludedList ? 'true' : 'false'}"
        >
          <span>Hembras excluidas (${ex.excluidas.length})</span>
          <span>${ex.showExcludedList ? '▲' : '▼'}</span>
        </button>
        ${ex.showExcludedList ? `
          <div class="iatf-excluded-list">
            ${ex.excluidas.map((entry) => {
              const fem = animalsById.get(entry.animal_id);
              return `
                <div class="iatf-excluded-row">
                  <div>
                    <strong>${esc(fem ? ANALYTICS.formatAnimalLabel(fem) : 'Hembra')}</strong>
                    <span class="form-hint" style="display:block;margin:1px 0 0;">
                      ${esc(entry.motivo || 'Excluida')} · D${esc(entry.dia)} (${esc(ANALYTICS.formatDateShort(entry.fecha))})
                    </span>
                  </div>
                  ${isActiveProtocol ? `
                    <button type="button" class="btn btn--secondary btn--sm" data-iatf-restore-female="${esc(entry.animal_id)}">Reincorporar</button>
                  ` : ''}
                </div>
              `;
            }).join('')}
          </div>
        ` : ''}
      </div>
    `;
    void proto;
  }

  function renderIntermediateStepListInner(proto, ex, stepMeta, analysis, isActiveProtocol) {
    const animalsById = bridge.getAnimalsById();
    const records = bridge.getRecords();
    const reproConfig = bridge.getReproConfig();
    const today = ANALYTICS.getTodayLocalISO();
    const appliedSet = new Set(ex.aplicadasIds || []);
    const q = ANALYTICS.normalizeSearchText(ex.searchQuery);
    const eligibleIds = analysis.eligibleIds;

    const metaById = new Map();
    let pregnantEligibleCount = 0;
    eligibleIds.forEach((aid) => {
      const f = animalsById.get(aid) || null;
      const isInactive = !ANALYTICS.isActiveAnimal(f);
      const derived = f ? bridge.deriveFemaleReproState(aid, records, reproConfig, today) : null;
      const isPrenada = Boolean(derived && derived.estado === 'prenada');
      if (isPrenada) pregnantEligibleCount += 1;
      metaById.set(aid, { f, isInactive, isPrenada });
    });

    const visibleIds = eligibleIds.filter((aid) => {
      if (!q) return true;
      const info = metaById.get(aid);
      const f = info ? info.f : null;
      if (!f) return false;
      const hay = ANALYTICS.normalizeSearchText([f.chapeta, f.nombre, f.categoria, f.lote].filter(Boolean).join(' '));
      return hay.includes(q);
    });

    if (eligibleIds.length === 0) {
      return '<p class="form-hint repro-picker__empty">No quedan hembras elegibles en este protocolo.</p>';
    }

    const alertBanner = pregnantEligibleCount > 0
      ? `
        <div class="repro-lock repro-lock--red" role="alert" style="margin-bottom:4px;">
          <strong class="repro-lock__title">Alerta clínica: ${pregnantEligibleCount} hembra(s) figura(n) como Preñada(s)</strong>
          <p class="repro-lock__msg">Riesgo de aborto al aplicar PGF u hormonas en D${esc(stepMeta.dia)}. Quedan fuera de "Marcar todas" y requieren confirmación al guardar.</p>
        </div>
      `
      : '';

    if (visibleIds.length === 0) {
      return `${alertBanner}<p class="form-hint repro-picker__empty">Sin hembras coincidentes con la búsqueda.</p>`;
    }

    return alertBanner + visibleIds.map((aid) => {
      const info = metaById.get(aid) || { f: null, isInactive: true, isPrenada: false };
      const { f, isInactive, isPrenada } = info;
      const checked = appliedSet.has(aid);
      const isExcludingThis = ex.excludingAnimalId === aid;
      const badges = [];
      if (isPrenada) {
        badges.push('<span class="repro-pill repro-pill--danger">Preñada · Riesgo aborto PGF</span>');
      }
      if (isInactive) {
        badges.push(`<span class="repro-pill repro-pill--muted">${esc(f ? `Inactiva (${f.estado || 'Baja'})` : 'Animal no encontrado')}</span>`);
      }
      return `
        <div class="iatf-exec-row${checked ? ' is-applied' : ''}${isPrenada ? ' is-danger' : ''}">
          <div class="iatf-exec-row__main">
            <label class="iatf-exec-check-label">
              <input
                type="checkbox"
                class="bulk-row__check"
                data-iatf-step-check="${esc(aid)}"
                ${checked ? ' checked' : ''}
                ${isActiveProtocol ? '' : ' disabled'}
              >
              <span class="bulk-row__info">
                <span class="bulk-row__title"><strong>${esc(f ? ANALYTICS.formatAnimalLabel(f) : 'Animal no encontrado')}</strong></span>
                <span class="bulk-row__sub">${esc(f ? (f.categoria || 'Hembra') : '')}${f && f.lote ? ` · ${esc(f.lote)}` : ''}</span>
                ${badges.length > 0 ? `<span class="iatf-lock-badges">${badges.join('')}</span>` : ''}
              </span>
            </label>
            ${isActiveProtocol ? `
              <button type="button" class="btn btn--danger-outline btn--sm" data-iatf-open-exclude="${esc(aid)}">Excluir</button>
            ` : ''}
          </div>
          ${isExcludingThis ? `
            <div class="iatf-exclude-box">
              <label class="form-label" for="iatf-exclude-motivo">Motivo de exclusión (D${stepMeta.dia})</label>
              <select id="iatf-exclude-motivo" class="form-input form-input--compact form-select">
                ${ANALYTICS.IATF_EXCLUSION_MOTIVOS.map((m) => `<option value="${esc(m)}"${ex.excludeMotivo === m ? ' selected' : ''}>${esc(m)}</option>`).join('')}
              </select>
              ${ex.excludeMotivo === 'Otro' ? `
                <input type="text" id="iatf-exclude-otro" class="form-input form-input--compact" maxlength="100" placeholder="Especifique el motivo…" value="${esc(ex.excludeOtroTexto)}">
              ` : ''}
              <div class="btn-row" style="margin-top:6px;">
                <button type="button" class="btn btn--danger btn--sm" data-iatf-confirm-exclude="${esc(aid)}">Confirmar exclusión</button>
                <button type="button" class="btn btn--secondary btn--sm" data-iatf-cancel-exclude="1">Cancelar</button>
              </div>
            </div>
          ` : ''}
        </div>
      `;
    }).join('');
    void proto;
  }

  function renderIatfStepListInner(proto, ex, analysis, isActiveProtocol) {
    const animalsById = bridge.getAnimalsById();
    const today = ANALYTICS.getTodayLocalISO();
    const { lote: defaultLote, stock: defaultStock, lotes, movs } = getLoteStockInfo(ex.d10LotePajillaId);
    const q = ANALYTICS.normalizeSearchText(ex.searchQuery);
    const eligibleIds = analysis.eligibleIds;

    const visibleIds = eligibleIds.filter((aid) => {
      const iaRec = analysis.iasByAnimalId.get(aid) || null;
      if (ex.d10Filter === 'pendientes' && iaRec) return false;
      if (ex.d10Filter === 'inseminadas' && !iaRec) return false;
      if (!q) return true;
      const f = animalsById.get(aid);
      if (!f) return false;
      const hay = ANALYTICS.normalizeSearchText([f.chapeta, f.nombre, f.categoria, f.lote].filter(Boolean).join(' '));
      return hay.includes(q);
    });

    if (eligibleIds.length === 0) {
      return '<p class="form-hint repro-picker__empty">No hay hembras elegibles (todas fueron excluidas o la lista está vacía).</p>';
    }
    if (visibleIds.length === 0) {
      return '<p class="form-hint repro-picker__empty">Sin hembras en este filtro.</p>';
    }

    return visibleIds.map((aid) => {
      const f = animalsById.get(aid);
      const iaRec = analysis.iasByAnimalId.get(aid) || null;

      if (iaRec) {
        const bullTxt = [iaRec.toro_nombre || 'Toro', iaRec.toro_codigo ? `(${iaRec.toro_codigo})` : ''].filter(Boolean).join(' ');
        const pajillasCount = sanitizePajillasUsadas(iaRec.pajillas_usadas);
        return `
          <div class="iatf-exec-row is-inseminated">
            <div class="iatf-d10-done">
              <div>
                <strong>${esc(f ? ANALYTICS.formatAnimalLabel(f) : 'Hembra')}</strong>
                <span class="repro-pill repro-pill--ok" style="margin-left:6px;">Inseminada</span>
                <p class="iatf-card__meta" style="margin-top:3px;">
                  ${esc(bullTxt)} · ${esc(String(pajillasCount))} paj. · ${esc(ANALYTICS.formatDateDisplay(iaRec.fecha))}
                  ${iaRec.inseminador ? ` · ${esc(iaRec.inseminador)}` : ''}
                </p>
              </div>
            </div>
          </div>
        `;
      }

      const precheck = f ? precheckFemaleForIatf(f, defaultLote, defaultStock, ex.d10Fecha || today) : null;
      const badges = [];
      if (precheck) {
        precheck.locks.forEach((lk) => {
          const cls = lk.level === 'red' ? 'repro-pill--danger' : 'repro-pill--warn';
          badges.push(`<span class="repro-pill ${cls}">${esc(lk.title)}</span>`);
        });
      }

      const isCustomOpen = ex.customIaAnimalId === aid && ex.customIaDraft;
      const cd = isCustomOpen ? ex.customIaDraft : null;
      const customLoteInfo = isCustomOpen ? getLoteStockInfo(cd.lote_pajilla_id) : null;
      const customEval = (isCustomOpen && f)
        ? bridge.evaluateReproLocks({
            kind: 'ia',
            female: f,
            semenLote: customLoteInfo.lote,
            pajillasUsadas: sanitizePajillasUsadas(cd.pajillas_usadas),
            currentStock: customLoteInfo.stock,
            eventFecha: ex.d10Fecha || today,
            animalsById,
            reproRecords: bridge.getRecords(),
            reproConfig: bridge.getReproConfig(),
            todayISO: today
          })
        : null;
      const customVisibleLocks = (customEval && Array.isArray(customEval.locks))
        ? customEval.locks.filter((l) => l && l.id !== 'parentesco_incompleto')
        : [];

      return `
        <div class="iatf-exec-row">
          <div class="iatf-d10-pending">
            <div class="iatf-d10-info">
              <strong>${esc(f ? ANALYTICS.formatAnimalLabel(f) : 'Animal no encontrado')}</strong>
              <span class="iatf-cat-meta">${esc(f ? (f.categoria || 'Hembra') : '')}${f && f.lote ? ` · ${esc(f.lote)}` : ''}</span>
              ${badges.length > 0 ? `<div class="iatf-lock-badges">${badges.join('')}</div>` : ''}
            </div>
            ${isActiveProtocol ? `
              <div class="iatf-d10-btns">
                <button
                  type="button"
                  class="btn btn--primary btn--sm"
                  data-iatf-quick-ia="${esc(aid)}"
                  ${state.isSaving || !defaultLote || defaultStock < 1 ? 'disabled' : ''}
                >
                  Inseminar
                </button>
                <button
                  type="button"
                  class="btn btn--secondary btn--sm"
                  data-iatf-toggle-custom-ia="${esc(aid)}"
                  ${state.isSaving ? 'disabled' : ''}
                >
                  ${isCustomOpen ? 'Cerrar' : 'Otro toro / detalle'}
                </button>
              </div>
            ` : '<span class="repro-pill repro-pill--muted">Pendiente</span>'}
          </div>

          ${isCustomOpen ? `
            <div class="iatf-custom-ia-box">
              <div class="form-field">
                <label class="form-label" for="iatf-custom-lote-${esc(aid)}">Lote de pajillas *</label>
                <select id="iatf-custom-lote-${esc(aid)}" class="form-input form-input--compact form-select" data-iatf-custom-field="lote_pajilla_id">
                  <option value="">Seleccione un lote…</option>
                  ${lotes.map((l) => {
                    const st = TERMO.calculateLoteStock(l, movs);
                    const lbl = `${l.toro_nombre || 'Sin nombre'}${l.toro_codigo ? ` (${l.toro_codigo})` : ''} · C${l.canastilla || '-'} · Stock: ${st}`;
                    return `<option value="${esc(l.id)}"${cd.lote_pajilla_id === l.id ? ' selected' : ''}>${esc(lbl)}</option>`;
                  }).join('')}
                </select>
              </div>
              <div class="form-grid form-grid--two" style="margin-top:8px;">
                <div class="form-field">
                  <span class="form-label">Pajillas usadas</span>
                  <div class="segmented-group segmented-group--2" role="radiogroup" aria-label="Pajillas usadas">
                    <label class="segmented-radio">
                      <input type="radio" name="iatf_custom_pajillas" value="1"${String(cd.pajillas_usadas) !== '2' ? ' checked' : ''} data-iatf-custom-field="pajillas_usadas">
                      <span>1 pajilla</span>
                    </label>
                    <label class="segmented-radio">
                      <input type="radio" name="iatf_custom_pajillas" value="2"${String(cd.pajillas_usadas) === '2' ? ' checked' : ''} data-iatf-custom-field="pajillas_usadas">
                      <span>2 pajillas</span>
                    </label>
                  </div>
                </div>
                <div class="form-field">
                  <label class="form-label" for="iatf-custom-cc-${esc(aid)}">Condición corp. (1–5)</label>
                  <input type="number" id="iatf-custom-cc-${esc(aid)}" class="form-input form-input--compact" inputmode="decimal" step="0.25" min="1" max="5" placeholder="Ej. 3.5" value="${esc(cd.condicion_corporal)}" data-iatf-custom-field="condicion_corporal">
                </div>
              </div>
              <div class="form-field" style="margin-top:8px;">
                <label class="form-label" for="iatf-custom-notas-${esc(aid)}">Nota puntual (opcional)</label>
                <input type="text" id="iatf-custom-notas-${esc(aid)}" class="form-input form-input--compact" maxlength="200" placeholder="Observaciones de esta vaca…" value="${esc(cd.notas)}" data-iatf-custom-field="notas">
              </div>
              ${customVisibleLocks.length > 0 ? `
                <div class="repro-locks-wrap" style="margin-top:8px;">
                  ${customVisibleLocks.map((lk) => {
                    const cls = lk.level === 'block'
                      ? 'repro-lock--block'
                      : lk.level === 'red'
                        ? 'repro-lock--red'
                        : 'repro-lock--yellow';
                    return `<div class="repro-lock ${cls}"><strong class="repro-lock__title">${esc(lk.title)}</strong><p class="repro-lock__msg">${esc(lk.message)}</p></div>`;
                  }).join('')}
                </div>
              ` : ''}
              <div class="btn-row" style="margin-top:8px;">
                <button
                  type="button"
                  class="btn btn--primary btn--sm"
                  data-iatf-save-custom-ia="${esc(aid)}"
                  ${state.isSaving || (customEval && customEval.hasBlock) || !customLoteInfo.lote ? 'disabled' : ''}
                >
                  ${state.isSaving ? 'Guardando…' : 'Guardar IA'}
                </button>
                <button type="button" class="btn btn--secondary btn--sm" data-iatf-toggle-custom-ia="${esc(aid)}">Cancelar</button>
              </div>
            </div>
          ` : ''}
        </div>
      `;
    }).join('');
  }

  function renderExecPanelHTML() {
    if (!state.execState) return '';
    const proto = getProtocolById(state.execState.protocoloId);
    if (!proto) {
      return `
        <div class="field-card repro-form-card">
          <p class="form-hint">El protocolo seleccionado no está disponible o fue eliminado.</p>
          <button type="button" class="btn btn--secondary btn--sm" data-action="repro-cancel-panel">Cerrar</button>
        </div>
      `;
    }
    const ex = state.execState;
    const today = ANALYTICS.getTodayLocalISO();
    const analysis = analyzeExecProtocol(proto, ex, today);
    const stepMeta = analysis.stepsMeta[ex.activeStepIndex] || analysis.stepsMeta[0];
    if (!stepMeta) return '';
    const eligibleSet = new Set(analysis.eligibleIds);
    const isActiveProtocol = (proto.estado || 'activo') === 'activo';
    const isIatfStep = stepMeta.es_iatf;
    const { lote: defLote, stock: defStock, lotes, movs } = getLoteStockInfo(ex.d10LotePajillaId);
    const allInseminated = Boolean(
      isActiveProtocol &&
      analysis.iatfStep &&
      analysis.totalEligible > 0 &&
      analysis.totalInseminated >= analysis.totalEligible
    );

    const statusBadgeCls = proto.estado === 'completado'
      ? 'repro-pill--ok'
      : proto.estado === 'cancelado'
        ? 'repro-pill--muted'
        : 'repro-pill--info';
    const statusBadgeLabel = proto.estado === 'completado'
      ? 'Completado'
      : proto.estado === 'cancelado'
        ? 'Cancelado'
        : 'Activo';

    return `
      <section id="panel-iatf-exec" class="field-card field-card--highlight repro-form-card iatf-exec-panel">
        <div class="iatf-exec-head">
          <div>
            <div class="iatf-card__title-row">
              <h3 class="inline-panel__title" style="margin:0;">${esc(proto.nombre || 'Protocolo IATF')}</h3>
              <span class="repro-pill ${statusBadgeCls}">${esc(statusBadgeLabel)}</span>
            </div>
            <p class="form-hint" style="margin:3px 0 0;">
              ${esc(formatProtocolLoteLabel(proto.lote))}
              · D0: ${esc(ANALYTICS.formatDateDisplay(proto.fecha))}
              · ${analysis.totalEligible} elegibles · ${analysis.totalExcluded} excluidas
            </p>
          </div>
          <button type="button" class="btn btn--secondary btn--sm" data-action="repro-cancel-panel">Cerrar</button>
        </div>

        ${state.execError ? `<div class="status-banner status-banner--error" role="alert" style="margin:8px 0;">${esc(state.execError)}</div>` : ''}

        ${allInseminated ? `
          <div class="repro-linked-note" style="margin:8px 0;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <span><strong>Todas las hembras elegibles fueron inseminadas (${analysis.totalInseminated}/${analysis.totalEligible}).</strong></span>
            <button type="button" class="btn btn--primary btn--sm" data-iatf-set-estado="completado">Marcar completado</button>
          </div>
        ` : ''}

        <div class="iatf-step-strip iatf-step-strip--exec" role="tablist" aria-label="Pasos del protocolo">
          ${analysis.stepsMeta.map((s) => {
            const selected = s.index === stepMeta.index;
            const cls = [
              'iatf-step-chip',
              selected ? 'is-selected' : '',
              s.isDone ? 'is-done' : (s.statusCode === 'overdue' ? 'is-overdue' : (s.statusCode === 'today' ? 'is-today' : ''))
            ].filter(Boolean).join(' ');
            return `
              <button
                type="button"
                class="${cls}"
                role="tab"
                aria-selected="${selected ? 'true' : 'false'}"
                data-iatf-switch-step="${s.index}"
              >
                <strong>D${s.dia}${s.es_iatf ? ' · IA' : ''}</strong>
                <span>${s.doneCount}/${s.totalCount} · ${esc(ANALYTICS.formatDateShort(s.scheduledDate))}</span>
              </button>
            `;
          }).join('')}
        </div>

        <div class="iatf-active-step-box">
          <div class="iatf-active-step-title">
            <strong>Día ${stepMeta.dia}: ${esc(stepMeta.titulo)}</strong>
            <span class="repro-pill ${stepMeta.isDone ? 'repro-pill--ok' : (stepMeta.statusCode === 'overdue' ? 'repro-pill--danger' : (stepMeta.statusCode === 'today' ? 'repro-pill--warn' : 'repro-pill--info'))}">
              ${esc(stepMeta.statusLabel)}
            </span>
          </div>
          <p class="form-hint" style="margin:2px 0 0;">
            Fecha programada: ${esc(ANALYTICS.formatDateDisplay(stepMeta.scheduledDate))}
            ${stepMeta.detalle ? ` · ${esc(stepMeta.detalle)}` : ''}
          </p>
        </div>

        ${!isIatfStep ? `
          <div class="form-grid form-grid--two" style="margin-top:10px;">
            <div class="form-field">
              <label class="form-label" for="iatf-exec-fecha">Fecha de ejecución</label>
              <input type="date" id="iatf-exec-fecha" class="form-input form-input--compact" max="${esc(today)}" value="${esc(ex.fechaEjecucion)}"${isActiveProtocol ? '' : ' disabled'}>
            </div>
            <div class="form-field">
              <label class="form-label" for="iatf-exec-search">Buscar hembra</label>
              <input type="search" id="iatf-exec-search" class="form-input form-input--compact" placeholder="Chapeta o nombre…" value="${esc(ex.searchQuery)}" autocomplete="off">
            </div>
          </div>

          ${isActiveProtocol ? `
            <div class="iatf-toolbar">
              <span class="form-hint" style="margin:0;">Aplicadas: <strong id="iatf-applied-count">${ex.aplicadasIds.filter((id) => eligibleSet.has(id)).length}</strong>/${analysis.eligibleIds.length}</span>
              <button type="button" class="btn-link" data-iatf-mark-all-pending="1">Marcar todas las pendientes</button>
            </div>
          ` : ''}

          <div id="iatf-step-list" class="iatf-exec-list">
            ${renderIntermediateStepListInner(proto, ex, stepMeta, analysis, isActiveProtocol)}
          </div>

          ${renderExcludedListHTML(proto, ex, isActiveProtocol)}

          ${isActiveProtocol ? `
            <div class="repro-bulk-footer">
              <button type="button" id="btn-save-iatf-step" class="btn btn--primary" style="width:100%;"${state.isSaving ? ' disabled' : ''}>
                ${state.isSaving ? 'Guardando avance…' : 'Guardar avance'}
              </button>
            </div>
          ` : ''}
        ` : `
          <div class="iatf-d10-header">
            <div class="form-grid form-grid--two">
              <div class="form-field">
                <label class="form-label" for="iatf-d10-fecha">Fecha de IA</label>
                <input type="date" id="iatf-d10-fecha" class="form-input form-input--compact" max="${esc(today)}" value="${esc(ex.d10Fecha)}"${isActiveProtocol ? '' : ' disabled'}>
              </div>
              <div class="form-field">
                <label class="form-label" for="iatf-d10-insem">Inseminador</label>
                <input type="text" id="iatf-d10-insem" class="form-input form-input--compact" maxlength="80" value="${esc(ex.d10Inseminador)}" placeholder="Nombre técnico"${isActiveProtocol ? '' : ' disabled'}>
              </div>
            </div>
            <div class="form-field" style="margin-top:8px;">
              <label class="form-label" for="iatf-d10-lote">Toro / lote de pajillas por defecto</label>
              <select id="iatf-d10-lote" class="form-input form-input--compact form-select"${isActiveProtocol ? '' : ' disabled'}>
                <option value="">Seleccione un lote…</option>
                ${lotes.map((l) => {
                  const st = TERMO.calculateLoteStock(l, movs);
                  const lbl = `${l.toro_nombre || 'Sin nombre'}${l.toro_codigo ? ` (${l.toro_codigo})` : ''} · C${l.canastilla || '-'} · Stock: ${st}`;
                  return `<option value="${esc(l.id)}"${ex.d10LotePajillaId === l.id ? ' selected' : ''}>${esc(lbl)}</option>`;
                }).join('')}
              </select>
              <div id="iatf-d10-stock">${renderStockBannerHTML(stepMeta.pendingCount, ex.d10LotePajillaId)}</div>
            </div>
            <p class="form-hint" style="margin-top:6px;">
              El estado <strong>Inseminada</strong> se deriva directamente de las IAs guardadas vinculadas a este protocolo.
              Stock actual del toro elegido: <strong id="iatf-d10-stock-num">${defLote ? defStock : '—'}</strong>.
            </p>
          </div>

          <div class="form-field" style="margin-top:10px;">
            <input type="search" id="iatf-exec-search" class="form-input form-input--compact" placeholder="Buscar chapeta o nombre…" value="${esc(ex.searchQuery)}" autocomplete="off">
          </div>

          <div class="termo-canastilla-bar" role="group" aria-label="Filtrar hembras IATF" style="margin-top:8px;">
            <button type="button" class="termo-canastilla-pill${ex.d10Filter === 'pendientes' ? ' is-active' : ''}" data-iatf-d10-filter="pendientes">Pendientes (${stepMeta.pendingCount})</button>
            <button type="button" class="termo-canastilla-pill${ex.d10Filter === 'todas' ? ' is-active' : ''}" data-iatf-d10-filter="todas">Todas (${stepMeta.totalCount})</button>
            <button type="button" class="termo-canastilla-pill${ex.d10Filter === 'inseminadas' ? ' is-active' : ''}" data-iatf-d10-filter="inseminadas">Inseminadas (${stepMeta.doneCount})</button>
          </div>

          <div id="iatf-step-list" class="iatf-exec-list">
            ${renderIatfStepListInner(proto, ex, analysis, isActiveProtocol)}
          </div>

          ${renderExcludedListHTML(proto, ex, false)}
        `}

        <div class="iatf-close-bar">
          ${isActiveProtocol ? `
            <button type="button" class="btn btn--secondary btn--sm" data-iatf-set-estado="completado">Marcar completado</button>
            <button type="button" class="btn btn--secondary btn--sm" data-iatf-set-estado="cancelado">Cancelar protocolo</button>
          ` : `
            <button type="button" class="btn btn--secondary btn--sm" data-iatf-set-estado="activo">Reactivar protocolo</button>
          `}
          <button type="button" class="btn btn--danger-outline btn--sm" data-iatf-delete="${esc(proto.id)}"${state.isDeleting ? ' disabled' : ''}>Eliminar protocolo</button>
        </div>
      </section>
    `;
  }

  /* ========================================================================
     Acciones de Guardado y Borrado
     ======================================================================== */

  async function handleSaveCreate() {
    if (state.isSaving || !state.formDraft) return;
    const d = state.formDraft;
    const nombre = String(d.nombre || '').trim();
    if (!nombre) {
      state.formError = 'Ingrese un nombre para el protocolo IATF.';
      bridge.rerender();
      return;
    }
    if (!ANALYTICS.parseLocalDateParts(d.fecha)) {
      state.formError = 'Seleccione una fecha válida para el Día 0.';
      bridge.rerender();
      return;
    }
    if (!Array.isArray(d.pasos) || d.pasos.length < 2) {
      state.formError = 'El protocolo debe tener al menos 2 pasos.';
      bridge.rerender();
      return;
    }

    const iatfCount = d.pasos.filter((p) => p && p.es_iatf === true).length;
    if (iatfCount !== 1) {
      state.formError = 'Marque exactamente un paso como Paso IATF.';
      bridge.rerender();
      return;
    }

    const normalizedPasos = [];
    for (let i = 0; i < d.pasos.length; i += 1) {
      const s = d.pasos[i];
      const dia = Number(s.dia);
      if (!Number.isFinite(dia) || !Number.isInteger(dia) || dia < 0 || dia > 60) {
        state.formError = `El día del paso ${i + 1} debe ser un número entero entre 0 y 60.`;
        bridge.rerender();
        return;
      }
      const titulo = String(s.titulo || '').trim();
      if (!titulo) {
        state.formError = `Ingrese el título del paso ${i + 1}.`;
        bridge.rerender();
        return;
      }
      normalizedPasos.push({
        dia,
        titulo,
        detalle: String(s.detalle || '').trim(),
        es_iatf: Boolean(s.es_iatf),
        ejecutado_fecha: null,
        hembras_aplicadas_ids: []
      });
    }
    normalizedPasos.sort((a, b) => a.dia - b.dia);

    const animalsById = bridge.getAnimalsById();
    const hembrasIds = Array.from(new Set(
      (Array.isArray(d.hembras_ids) ? d.hembras_ids : []).filter((id) => {
        const a = animalsById.get(id);
        return ANALYTICS.isReproductiveFemale(a);
      })
    ));
    if (hembrasIds.length === 0) {
      state.formError = 'Seleccione al menos una hembra activa (Vaca o Novilla).';
      bridge.rerender();
      return;
    }

    const { lote, stock } = getLoteStockInfo(d.lote_pajilla_default_id);
    const redWarnings = [];
    hembrasIds.forEach((aid) => {
      const fem = animalsById.get(aid);
      if (!fem) return;
      const check = precheckFemaleForIatf(fem, lote, stock, d.fecha);
      if (check.hasRed) {
        const reasons = check.locks.filter((l) => l.level === 'red').map((l) => l.title).join(', ');
        redWarnings.push(`${ANALYTICS.formatAnimalLabel(fem)}: ${reasons}`);
      }
    });

    const executeSave = async () => {
      if (state.isSaving) return;
      state.isSaving = true;
      state.formError = '';
      const btn = document.getElementById('btn-save-iatf-create');
      if (btn) btn.disabled = true;
      try {
        const saved = await DB.put('reproduccion', {
          tipo: 'protocolo_iatf',
          nombre,
          lote: String(d.lote || 'Todos').trim(),
          fecha: d.fecha,
          pasos: normalizedPasos,
          hembras_ids: hembrasIds,
          excluidas: [],
          lote_pajilla_default_id: d.lote_pajilla_default_id || null,
          inseminador_default: String(d.inseminador_default || '').trim(),
          estado: 'activo',
          notas: String(d.notas || '').trim(),
          deleted: false
        });
        await bridge.reloadAll();
        await bridge.host.refreshStats();
        bridge.setNotice(`Protocolo "${saved.nombre}" creado con ${hembrasIds.length} hembra(s).`);
        bridge.host.showToast('Protocolo IATF creado.');
        discardUnsavedChanges();
        state.isSaving = false;
        bridge.closePanel({ rerender: true });
      } catch (err) {
        state.isSaving = false;
        bridge.host.reportError(err, 'Error creando protocolo IATF');
      } finally {
        state.isSaving = false;
        const btnAfter = document.getElementById('btn-save-iatf-create');
        if (btnAfter) btnAfter.disabled = false;
      }
    };

    if (redWarnings.length > 0 && typeof bridge.host.openConfirmModal === 'function') {
      const preview = redWarnings.slice(0, 6).join('\n');
      const more = redWarnings.length > 6 ? `\n…y ${redWarnings.length - 6} más.` : '';
      bridge.host.openConfirmModal({
        pushHistory: true,
        unwindBeforeLeave: true,
        title: 'Alertas críticas en la selección',
        message: `Hay ${redWarnings.length} hembra(s) seleccionada(s) con alerta roja (riesgo de aborto o consanguinidad):\n\n${preview}${more}\n\n¿Desea crear el protocolo de todos modos?`,
        stayLabel: 'Revisar selección',
        leaveLabel: 'Crear de todos modos',
        onLeave: () => {
          executeSave();
        }
      });
      return;
    }

    await executeSave();
  }

  async function handleSaveStepProgress() {
    if (state.isSaving || !state.execState) return;
    const ex = state.execState;
    const proto = getProtocolById(ex.protocoloId);
    if (!proto) return;
    const today = ANALYTICS.getTodayLocalISO();
    if (!ANALYTICS.parseLocalDateParts(ex.fechaEjecucion) || ex.fechaEjecucion > today) {
      state.execError = 'Seleccione una fecha de ejecución válida (no futura).';
      bridge.rerender();
      return;
    }

    const analysis = analyzeExecProtocol(proto, ex, today);
    const eligibleSet = new Set(analysis.eligibleIds);
    const excludedSet = new Set(ex.excluidas.map((e) => e.animal_id));
    const cleanIds = Array.from(new Set(ex.aplicadasIds.filter((id) => id && !excludedSet.has(id))));
    const stepObjPrev = Array.isArray(proto.pasos) ? proto.pasos[ex.activeStepIndex] : null;
    const prevAppliedSet = new Set(
      stepObjPrev && Array.isArray(stepObjPrev.hembras_aplicadas_ids)
        ? stepObjPrev.hembras_aplicadas_ids.filter((id) => typeof id === 'string' && id.trim() !== '')
        : []
    );
    const animalsById = bridge.getAnimalsById();
    const records = bridge.getRecords();
    const reproConfig = bridge.getReproConfig();
    const pregnantSelectedLabels = [];
    const inactiveNewlyMarkedLabels = [];

    cleanIds.forEach((aid) => {
      if (!eligibleSet.has(aid)) return;
      const fem = animalsById.get(aid) || null;
      if (fem) {
        const derived = bridge.deriveFemaleReproState(aid, records, reproConfig, today);
        if (derived && derived.estado === 'prenada') {
          pregnantSelectedLabels.push(ANALYTICS.formatAnimalLabel(fem));
        }
      }
      if (!ANALYTICS.isActiveAnimal(fem) && !prevAppliedSet.has(aid)) {
        inactiveNewlyMarkedLabels.push(
          fem ? `${ANALYTICS.formatAnimalLabel(fem)} (${fem.estado || 'Inactiva'})` : 'Animal no encontrado'
        );
      }
    });

    const executeSave = async () => {
      if (state.isSaving || !state.execState) return;
      const currentEx = state.execState;
      const currentProto = getProtocolById(currentEx.protocoloId);
      if (!currentProto) return;

      state.isSaving = true;
      state.execError = '';
      const btn = document.getElementById('btn-save-iatf-step');
      if (btn) btn.disabled = true;

      try {
        const nextPasos = (Array.isArray(currentProto.pasos) ? currentProto.pasos : []).map((s, idx) => {
          if (idx !== currentEx.activeStepIndex) return Object.assign({}, s);
          const currExcludedSet = new Set(currentEx.excluidas.map((e) => e.animal_id));
          const currCleanIds = Array.from(new Set(currentEx.aplicadasIds.filter((id) => id && !currExcludedSet.has(id))));
          return Object.assign({}, s, {
            ejecutado_fecha: currCleanIds.length > 0 ? currentEx.fechaEjecucion : (s.ejecutado_fecha || null),
            hembras_aplicadas_ids: currCleanIds
          });
        });

        await DB.put('reproduccion', Object.assign({}, currentProto, {
          pasos: nextPasos,
          excluidas: currentEx.excluidas.slice(),
          deleted: false
        }));

        await bridge.reloadAll();
        await bridge.host.refreshStats();
        currentEx.initialSnapshot = buildExecDirtySnapshot(currentEx);
        bridge.setNotice(`Avance guardado en "${currentProto.nombre}" (Día ${(currentProto.pasos[currentEx.activeStepIndex] || {}).dia}).`);
        bridge.host.showToast('Avance del protocolo guardado.');
        state.isSaving = false;
        bridge.rerender();
      } catch (err) {
        state.isSaving = false;
        bridge.host.reportError(err, 'Error guardando avance de protocolo IATF');
      } finally {
        state.isSaving = false;
        const btnAfter = document.getElementById('btn-save-iatf-step');
        if (btnAfter) btnAfter.disabled = false;
      }
    };

    if ((pregnantSelectedLabels.length > 0 || inactiveNewlyMarkedLabels.length > 0) && typeof bridge.host.openConfirmModal === 'function') {
      const parts = [];
      const diaLabel = stepObjPrev && Number.isFinite(Number(stepObjPrev.dia)) ? `D${stepObjPrev.dia}` : 'este paso';
      if (pregnantSelectedLabels.length > 0) {
        const preview = pregnantSelectedLabels.slice(0, 6).join(', ');
        const more = pregnantSelectedLabels.length > 6 ? ` y ${pregnantSelectedLabels.length - 6} más` : '';
        parts.push(`Hay ${pregnantSelectedLabels.length} hembra(s) marcada(s) que figura(n) como Preñada(s) — riesgo de aborto por PGF u hormonas en ${diaLabel}:\n${preview}${more}`);
      }
      if (inactiveNewlyMarkedLabels.length > 0) {
        const preview = inactiveNewlyMarkedLabels.slice(0, 6).join(', ');
        const more = inactiveNewlyMarkedLabels.length > 6 ? ` y ${inactiveNewlyMarkedLabels.length - 6} más` : '';
        parts.push(`Hay ${inactiveNewlyMarkedLabels.length} hembra(s) inactiva(s) recién marcada(s):\n${preview}${more}`);
      }
      bridge.host.openConfirmModal({
        pushHistory: true,
        unwindBeforeLeave: true,
        title: pregnantSelectedLabels.length > 0 ? 'Alerta clínica: hembra preñada marcada' : 'Confirmar hembras inactivas',
        message: `${parts.join('\n\n')}\n\n¿Desea guardar el avance de todos modos?`,
        stayLabel: 'Revisar lista',
        leaveLabel: 'Guardar de todos modos',
        onLeave: () => {
          executeSave();
        }
      });
      return;
    }

    await executeSave();
  }

  async function executeIatfInsemination(animalId, options) {
    if (state.isSaving || !state.execState) return;
    const ex = state.execState;
    const proto = getProtocolById(ex.protocoloId);
    if (!proto) return;
    const female = bridge.getAnimalsById().get(animalId);
    if (!female || !ANALYTICS.isActiveAnimal(female) || !ANALYTICS.isFemale(female)) {
      state.execError = 'La hembra seleccionada no está activa.';
      bridge.rerender();
      return;
    }
    const today = ANALYTICS.getTodayLocalISO();
    const fecha = String(ex.d10Fecha || today).trim();
    if (!ANALYTICS.parseLocalDateParts(fecha) || fecha > today) {
      state.execError = 'La fecha de IA debe ser válida y no posterior a hoy.';
      bridge.rerender();
      return;
    }

    const { lote, stock } = getLoteStockInfo(options.lotePajillaId);
    if (!lote) {
      state.execError = 'Seleccione un lote de pajillas válido del termo.';
      bridge.rerender();
      return;
    }
    const pajillasUsadas = sanitizePajillasUsadas(options.pajillasUsadas);

    let ccVal = null;
    const rawCC = String(options.condicionCorporal || '').trim();
    if (rawCC !== '') {
      const parsedCC = Number(rawCC);
      if (!Number.isFinite(parsedCC) || parsedCC < 1 || parsedCC > 5) {
        state.execError = 'La condición corporal debe estar entre 1.0 y 5.0.';
        bridge.rerender();
        return;
      }
      ccVal = Math.round(parsedCC * 100) / 100;
    }

    const lockEval = bridge.evaluateReproLocks({
      kind: 'ia',
      female,
      semenLote: lote,
      pajillasUsadas,
      currentStock: stock,
      eventFecha: fecha,
      animalsById: bridge.getAnimalsById(),
      reproRecords: bridge.getRecords(),
      reproConfig: bridge.getReproConfig(),
      todayISO: today
    });

    if (lockEval.hasBlock) {
      state.execError = `Stock insuficiente en "${lote.toro_nombre || 'Lote'}". Disponible: ${stock}; requeridas: ${pajillasUsadas}.`;
      bridge.rerender();
      return;
    }

    const doSave = async () => {
      if (state.isSaving) return;
      state.isSaving = true;
      state.execError = '';
      // Deshabilitar todos los botones de IA para evitar carreras en la última pajilla
      const panelEl = document.getElementById('panel-iatf-exec');
      if (panelEl) {
        panelEl.querySelectorAll('[data-iatf-quick-ia], [data-iatf-save-custom-ia], [data-iatf-toggle-custom-ia]').forEach((b) => {
          b.disabled = true;
        });
      }
      try {
        const res = await DB.saveIAWithStrawMovement({
          animal_id: female.id,
          fecha,
          lote_pajilla_id: lote.id,
          pajillas_usadas: pajillasUsadas,
          inseminador: String(ex.d10Inseminador || '').trim(),
          condicion_corporal: ccVal,
          notas: String(options.notas || '').trim(),
          toro_nombre: String(lote.toro_nombre || '').trim(),
          toro_codigo: String(lote.toro_codigo || '').trim(),
          toro_raza: String(lote.raza || '').trim(),
          celo_id: null,
          protocolo_iatf_id: proto.id
        }, {
          motivo: `IATF (${proto.nombre || 'Protocolo'}) en ${ANALYTICS.formatAnimalLabel(female)}`,
          preventDuplicateInProtocol: true
        });

        await bridge.reloadAll();
        await bridge.host.refreshStats();
        ex.customIaAnimalId = null;
        ex.customIaDraft = null;
        ex.initialSnapshot = buildExecDirtySnapshot(ex);
        bridge.host.showToast(`IA IATF guardada (${ANALYTICS.formatAnimalLabel(female)}). Stock: ${res.resultingStock}.`);
        bridge.setNotice(`IA registrada en ${ANALYTICS.formatAnimalLabel(female)}. Stock restante de "${lote.toro_nombre}": ${res.resultingStock}.`);
        state.isSaving = false;
        bridge.rerender();
      } catch (err) {
        if (err && (err.code === 'INSUFFICIENT_STOCK' || err.code === 'LOTE_NOT_FOUND' || err.code === 'ALREADY_INSEMINATED_IN_PROTOCOL')) {
          state.execError = err.message;
          await bridge.reloadAll();
          state.isSaving = false;
          bridge.rerender();
        } else {
          state.isSaving = false;
          bridge.host.reportError(err, 'Error guardando IA del protocolo IATF');
          bridge.rerender();
        }
      } finally {
        state.isSaving = false;
      }
    };

    if ((lockEval.hasRed || lockEval.hasYellow) && typeof bridge.host.openConfirmModal === 'function') {
      const relevantLocks = lockEval.locks.filter((l) => l.level === 'red' || l.level === 'yellow');
      const msg = relevantLocks.map((l) => `${l.title}: ${l.message}`).join('\n\n');
      bridge.host.openConfirmModal({
        pushHistory: true,
        unwindBeforeLeave: true,
        title: lockEval.hasRed ? 'Confirmar alerta crítica antes de IA' : 'Confirmar alerta antes de IA',
        message: msg,
        stayLabel: 'Cancelar',
        leaveLabel: 'Confirmar e inseminar',
        onLeave: () => {
          doSave();
        }
      });
      return;
    }

    await doSave();
  }

  function handleChangeProtocolEstado(nextEstado) {
    if (state.isSaving || !state.execState) return;
    const protoId = state.execState.protocoloId;
    const activeStepIdx = state.execState.activeStepIndex;
    const proto = getProtocolById(protoId);
    if (!proto) return;

    const proceed = async () => {
      if (state.isSaving) return;
      const latestProto = getProtocolById(protoId);
      if (!latestProto) return;
      state.isSaving = true;
      try {
        await DB.put('reproduccion', Object.assign({}, latestProto, {
          estado: nextEstado,
          deleted: false
        }));
        await bridge.reloadAll();
        await bridge.host.refreshStats();
        initExecState(protoId, activeStepIdx);
        const label = nextEstado === 'completado' ? 'completado' : (nextEstado === 'cancelado' ? 'cancelado' : 'reactivado');
        bridge.host.showToast(`Protocolo marcado como ${label}.`);
        bridge.setNotice(`Protocolo "${latestProto.nombre}" marcado como ${label}.`);
        state.isSaving = false;
        bridge.rerender();
      } catch (err) {
        state.isSaving = false;
        bridge.host.reportError(err, 'Error actualizando estado de protocolo IATF');
      } finally {
        state.isSaving = false;
      }
    };

    const runAfterDiscardCheck = () => {
      if (!state.execState) {
        bridge.openExecPanel(protoId, activeStepIdx);
      }
      if (nextEstado === 'cancelado' && typeof bridge.host.openConfirmModal === 'function') {
        bridge.host.openConfirmModal({
          pushHistory: true,
          unwindBeforeLeave: true,
          title: 'Cancelar protocolo IATF',
          message: `¿Marcar "${proto.nombre}" como cancelado? Las IAs ya registradas en el historial se conservarán intactas.`,
          stayLabel: 'Volver',
          leaveLabel: 'Cancelar protocolo',
          onLeave: proceed
        });
        return;
      }
      proceed();
    };

    bridge.confirmDiscardIfDirty(runAfterDiscardCheck);
  }

  function confirmDeleteProtocol(protocoloId) {
    if (state.isDeleting) return;
    const proto = getProtocolById(protocoloId);
    if (!proto) return;

    bridge.host.openConfirmModal({
      pushHistory: true,
      unwindBeforeLeave: true,
      title: 'Eliminar protocolo IATF',
      message: `¿Eliminar el protocolo "${proto.nombre}"? Las IAs ya registradas en el historial y sus movimientos de pajillas en el termo NO se borrarán.`,
      stayLabel: 'Cancelar',
      leaveLabel: 'Eliminar protocolo',
      onLeave: async () => {
        if (state.isDeleting) return;
        state.isDeleting = true;
        try {
          await DB.softDelete('reproduccion', proto.id);
          await bridge.reloadAll();
          await bridge.host.refreshStats();
          state.isDeleting = false;
          if (state.execState && state.execState.protocoloId === proto.id) {
            discardUnsavedChanges();
            bridge.closePanel({ rerender: true });
          } else {
            bridge.rerender();
          }
          bridge.setNotice(`Protocolo "${proto.nombre}" eliminado. Las IAs históricas se conservan.`);
          bridge.host.showToast('Protocolo eliminado (IAs conservadas).');
        } catch (err) {
          state.isDeleting = false;
          bridge.host.reportError(err, 'Error eliminando protocolo IATF');
        } finally {
          state.isDeleting = false;
        }
      }
    });
  }

  /* ========================================================================
     Delegación de Eventos
     ======================================================================== */

  function refreshCreateSelectionDOM(rootEl) {
    if (!state.formDraft) return;
    const listEl = rootEl.querySelector('#iatf-create-females-list');
    if (listEl) listEl.innerHTML = renderCreateFemaleListInner(state.formDraft);
    const cntEl = rootEl.querySelector('#iatf-selected-count');
    if (cntEl) cntEl.textContent = String((state.formDraft.hembras_ids || []).length);
    const stockEl = rootEl.querySelector('#iatf-stock-banner');
    if (stockEl) stockEl.innerHTML = renderStockBannerHTML((state.formDraft.hembras_ids || []).length, state.formDraft.lote_pajilla_default_id);
  }

  function refreshExecListDOM(rootEl) {
    if (!state.execState) return;
    const proto = getProtocolById(state.execState.protocoloId);
    if (!proto) return;
    const analysis = analyzeExecProtocol(proto, state.execState);
    const stepMeta = analysis.stepsMeta[state.execState.activeStepIndex] || analysis.stepsMeta[0];
    if (!stepMeta) return;
    const isActive = (proto.estado || 'activo') === 'activo';
    const listEl = rootEl.querySelector('#iatf-step-list');
    if (listEl) {
      listEl.innerHTML = stepMeta.es_iatf
        ? renderIatfStepListInner(proto, state.execState, analysis, isActive)
        : renderIntermediateStepListInner(proto, state.execState, stepMeta, analysis, isActive);
    }
    const cntEl = rootEl.querySelector('#iatf-applied-count');
    if (cntEl) {
      const eligibleSet = new Set(analysis.eligibleIds);
      cntEl.textContent = String(state.execState.aplicadasIds.filter((id) => eligibleSet.has(id)).length);
    }
  }

  function handleClick(e, mainRoot) {
    const openBtn = e.target.closest('[data-iatf-open]');
    if (openBtn) {
      const protoId = openBtn.getAttribute('data-iatf-open');
      const stepIdxRaw = openBtn.getAttribute('data-iatf-step');
      const stepIdx = stepIdxRaw !== null ? Number(stepIdxRaw) : null;
      bridge.confirmDiscardIfDirty(() => {
        bridge.openExecPanel(protoId, Number.isInteger(stepIdx) ? stepIdx : null);
      });
      return true;
    }

    const delBtn = e.target.closest('[data-iatf-delete]');
    if (delBtn) {
      confirmDeleteProtocol(delBtn.getAttribute('data-iatf-delete'));
      return true;
    }

    if (e.target.closest('[data-iatf-toggle-closed]')) {
      state.showClosedProtocols = !state.showClosedProtocols;
      bridge.rerender();
      return true;
    }

    // Creación
    const presetBtn = e.target.closest('[data-iatf-preset]');
    if (presetBtn && state.formDraft) {
      const presetId = presetBtn.getAttribute('data-iatf-preset');
      state.formDraft.preset_id = presetId;
      state.formDraft.pasos = clonePresetSteps(presetId);
      bridge.rerender();
      return true;
    }

    if (e.target.closest('[data-iatf-add-step]') && state.formDraft) {
      const maxDia = state.formDraft.pasos.reduce((m, s) => Math.max(m, Number(s.dia) || 0), 0);
      state.formDraft.pasos.push({
        dia: Math.min(60, maxDia + 1),
        titulo: '',
        detalle: '',
        es_iatf: false
      });
      bridge.rerender();
      return true;
    }

    const rmStepBtn = e.target.closest('[data-iatf-remove-step]');
    if (rmStepBtn && state.formDraft && state.formDraft.pasos.length > 2) {
      const idx = Number(rmStepBtn.getAttribute('data-iatf-remove-step'));
      const removed = state.formDraft.pasos.splice(idx, 1)[0];
      if (removed && removed.es_iatf && state.formDraft.pasos.length > 0) {
        state.formDraft.pasos[state.formDraft.pasos.length - 1].es_iatf = true;
      }
      bridge.rerender();
      return true;
    }

    if (e.target.closest('[data-iatf-select-eligible]') && state.formDraft) {
      state.formDraft.hembras_ids = computeDefaultSelectedIds(
        state.formDraft.lote,
        state.formDraft.lote_pajilla_default_id,
        state.formDraft.fecha
      );
      refreshCreateSelectionDOM(mainRoot);
      return true;
    }

    if (e.target.closest('[data-iatf-select-none]') && state.formDraft) {
      state.formDraft.hembras_ids = [];
      refreshCreateSelectionDOM(mainRoot);
      return true;
    }

    // Ejecución en manga
    const switchStepBtn = e.target.closest('[data-iatf-switch-step]');
    if (switchStepBtn && state.execState) {
      const nextIdx = Number(switchStepBtn.getAttribute('data-iatf-switch-step'));
      const protoId = state.execState.protocoloId;
      if (Number.isInteger(nextIdx) && nextIdx !== state.execState.activeStepIndex) {
        bridge.confirmDiscardIfDirty(() => {
          bridge.openExecPanel(protoId, nextIdx);
        });
      }
      return true;
    }

    if (e.target.closest('[data-iatf-mark-all-pending]') && state.execState) {
      const ex = state.execState;
      const proto = getProtocolById(ex.protocoloId);
      if (proto) {
        const today = ANALYTICS.getTodayLocalISO();
        const analysis = analyzeExecProtocol(proto, ex, today);
        const excludedSet = new Set(ex.excluidas.map((x) => x.animal_id));
        const nextApplied = new Set(ex.aplicadasIds.filter((id) => id && !excludedSet.has(id)));
        const animalsById = bridge.getAnimalsById();
        const records = bridge.getRecords();
        const reproConfig = bridge.getReproConfig();
        let skippedPregnant = 0;
        let skippedInactive = 0;

        analysis.eligibleIds.forEach((id) => {
          if (nextApplied.has(id)) return;
          const fem = animalsById.get(id) || null;
          if (!ANALYTICS.isActiveAnimal(fem)) {
            skippedInactive += 1;
            return;
          }
          const derived = bridge.deriveFemaleReproState(id, records, reproConfig, today);
          if (derived && derived.estado === 'prenada') {
            skippedPregnant += 1;
            return;
          }
          nextApplied.add(id);
        });

        ex.aplicadasIds = Array.from(nextApplied);
        refreshExecListDOM(mainRoot);

        if (skippedPregnant > 0 || skippedInactive > 0) {
          const msgs = [];
          if (skippedPregnant > 0) msgs.push(`${skippedPregnant} preñada(s)`);
          if (skippedInactive > 0) msgs.push(`${skippedInactive} inactiva(s)`);
          bridge.host.showToast(`Se omitieron ${msgs.join(' y ')} al marcar pendientes.`);
        }
      }
      return true;
    }

    const openExclBtn = e.target.closest('[data-iatf-open-exclude]');
    if (openExclBtn && state.execState) {
      const aid = openExclBtn.getAttribute('data-iatf-open-exclude');
      state.execState.excludingAnimalId = state.execState.excludingAnimalId === aid ? null : aid;
      state.execState.excludeMotivo = ANALYTICS.IATF_EXCLUSION_MOTIVOS[0];
      state.execState.excludeOtroTexto = '';
      refreshExecListDOM(mainRoot);
      return true;
    }

    if (e.target.closest('[data-iatf-cancel-exclude]') && state.execState) {
      state.execState.excludingAnimalId = null;
      state.execState.excludeOtroTexto = '';
      refreshExecListDOM(mainRoot);
      return true;
    }

    const confirmExclBtn = e.target.closest('[data-iatf-confirm-exclude]');
    if (confirmExclBtn && state.execState) {
      const aid = confirmExclBtn.getAttribute('data-iatf-confirm-exclude');
      const proto = getProtocolById(state.execState.protocoloId);
      const stepObj = proto && Array.isArray(proto.pasos) ? proto.pasos[state.execState.activeStepIndex] : null;
      const motivoRaw = state.execState.excludeMotivo === 'Otro'
        ? (String(state.execState.excludeOtroTexto || '').trim() || 'Otro')
        : state.execState.excludeMotivo;
      if (!state.execState.excluidas.some((x) => x.animal_id === aid)) {
        state.execState.excluidas.push({
          animal_id: aid,
          motivo: motivoRaw,
          dia: stepObj ? (Number(stepObj.dia) || 0) : 0,
          fecha: ANALYTICS.getTodayLocalISO()
        });
      }
      state.execState.aplicadasIds = state.execState.aplicadasIds.filter((id) => id !== aid);
      state.execState.excludingAnimalId = null;
      state.execState.excludeOtroTexto = '';
      bridge.rerender();
      return true;
    }

    const restoreBtn = e.target.closest('[data-iatf-restore-female]');
    if (restoreBtn && state.execState) {
      const aid = restoreBtn.getAttribute('data-iatf-restore-female');
      state.execState.excluidas = state.execState.excluidas.filter((x) => x.animal_id !== aid);
      bridge.rerender();
      return true;
    }

    if (e.target.closest('[data-iatf-toggle-excluded]') && state.execState) {
      state.execState.showExcludedList = !state.execState.showExcludedList;
      bridge.rerender();
      return true;
    }

    if (e.target.closest('#btn-save-iatf-step')) {
      handleSaveStepProgress();
      return true;
    }

    const d10FilterBtn = e.target.closest('[data-iatf-d10-filter]');
    if (d10FilterBtn && state.execState) {
      state.execState.d10Filter = d10FilterBtn.getAttribute('data-iatf-d10-filter') || 'pendientes';
      mainRoot.querySelectorAll('[data-iatf-d10-filter]').forEach((b) => {
        b.classList.toggle('is-active', b.getAttribute('data-iatf-d10-filter') === state.execState.d10Filter);
      });
      refreshExecListDOM(mainRoot);
      return true;
    }

    const quickIaBtn = e.target.closest('[data-iatf-quick-ia]');
    if (quickIaBtn && state.execState) {
      const aid = quickIaBtn.getAttribute('data-iatf-quick-ia');
      executeIatfInsemination(aid, {
        lotePajillaId: state.execState.d10LotePajillaId,
        pajillasUsadas: 1,
        condicionCorporal: '',
        notas: ''
      });
      return true;
    }

    const toggleCustomIaBtn = e.target.closest('[data-iatf-toggle-custom-ia]');
    if (toggleCustomIaBtn && state.execState) {
      const aid = toggleCustomIaBtn.getAttribute('data-iatf-toggle-custom-ia');
      if (state.execState.customIaAnimalId === aid) {
        state.execState.customIaAnimalId = null;
        state.execState.customIaDraft = null;
      } else {
        state.execState.customIaAnimalId = aid;
        state.execState.customIaDraft = {
          lote_pajilla_id: state.execState.d10LotePajillaId || '',
          pajillas_usadas: '1',
          condicion_corporal: '',
          notas: ''
        };
      }
      refreshExecListDOM(mainRoot);
      return true;
    }

    const saveCustomIaBtn = e.target.closest('[data-iatf-save-custom-ia]');
    if (saveCustomIaBtn && state.execState && state.execState.customIaDraft) {
      const aid = saveCustomIaBtn.getAttribute('data-iatf-save-custom-ia');
      const cd = state.execState.customIaDraft;
      executeIatfInsemination(aid, {
        lotePajillaId: cd.lote_pajilla_id,
        pajillasUsadas: sanitizePajillasUsadas(cd.pajillas_usadas),
        condicionCorporal: cd.condicion_corporal,
        notas: cd.notas
      });
      return true;
    }

    const setEstadoBtn = e.target.closest('[data-iatf-set-estado]');
    if (setEstadoBtn) {
      handleChangeProtocolEstado(setEstadoBtn.getAttribute('data-iatf-set-estado'));
      return true;
    }

    return false;
  }

  function handleInput(e, mainRoot) {
    if (state.formDraft) {
      if (e.target.id === 'iatf-nombre') {
        state.formDraft.nombre = e.target.value;
        return true;
      }
      if (e.target.id === 'iatf-inseminador') {
        state.formDraft.inseminador_default = e.target.value;
        return true;
      }
      if (e.target.id === 'iatf-notas') {
        state.formDraft.notas = e.target.value;
        return true;
      }
      if (e.target.id === 'iatf-create-search') {
        state.selectionSearchQuery = e.target.value;
        if (selectionSearchTimer) clearTimeout(selectionSearchTimer);
        selectionSearchTimer = setTimeout(() => {
          const listEl = mainRoot.querySelector('#iatf-create-females-list');
          if (listEl && state.formDraft) listEl.innerHTML = renderCreateFemaleListInner(state.formDraft);
        }, 60);
        return true;
      }
      const stepField = e.target.getAttribute('data-iatf-step-field');
      if (stepField) {
        const idx = Number(e.target.getAttribute('data-step-idx'));
        if (state.formDraft.pasos[idx]) {
          state.formDraft.pasos[idx][stepField] = stepField === 'dia'
            ? (e.target.value === '' ? 0 : Math.trunc(Number(e.target.value)))
            : e.target.value;
          if (stepField === 'dia') {
            const dateBadge = mainRoot.querySelector(`[data-iatf-step-date="${idx}"]`);
            if (dateBadge) {
              const sched = state.formDraft.fecha ? ANALYTICS.addCalendarDays(state.formDraft.fecha, state.formDraft.pasos[idx].dia) : '';
              dateBadge.textContent = sched ? ANALYTICS.formatDateDisplay(sched) : '—';
            }
          }
        }
        return true;
      }
    }

    if (state.execState) {
      if (e.target.id === 'iatf-exec-search') {
        state.execState.searchQuery = e.target.value;
        if (execSearchTimer) clearTimeout(execSearchTimer);
        execSearchTimer = setTimeout(() => {
          refreshExecListDOM(mainRoot);
        }, 60);
        return true;
      }
      if (e.target.id === 'iatf-exclude-otro') {
        state.execState.excludeOtroTexto = e.target.value;
        return true;
      }
      if (e.target.id === 'iatf-d10-insem') {
        state.execState.d10Inseminador = e.target.value;
        return true;
      }
      const customField = e.target.getAttribute('data-iatf-custom-field');
      if (customField && state.execState.customIaDraft) {
        if (customField === 'condicion_corporal' || customField === 'notas') {
          state.execState.customIaDraft[customField] = e.target.value;
          return true;
        }
      }
    }

    return false;
  }

  function handleChange(e, mainRoot) {
    if (state.formDraft) {
      if (e.target.id === 'iatf-fecha') {
        state.formDraft.fecha = e.target.value;
        state.formDraft.pasos.forEach((step, idx) => {
          const badge = mainRoot.querySelector(`[data-iatf-step-date="${idx}"]`);
          if (badge) {
            const sched = state.formDraft.fecha ? ANALYTICS.addCalendarDays(state.formDraft.fecha, step.dia) : '';
            badge.textContent = sched ? ANALYTICS.formatDateDisplay(sched) : '—';
          }
        });
        refreshCreateSelectionDOM(mainRoot);
        return true;
      }
      if (e.target.id === 'iatf-lote') {
        state.formDraft.lote = String(e.target.value || '').trim() || 'Todos';
        state.formDraft.hembras_ids = computeDefaultSelectedIds(
          state.formDraft.lote,
          state.formDraft.lote_pajilla_default_id,
          state.formDraft.fecha
        );
        refreshCreateSelectionDOM(mainRoot);
        return true;
      }
      if (e.target.id === 'iatf-pajilla-default') {
        state.formDraft.lote_pajilla_default_id = e.target.value || '';
        refreshCreateSelectionDOM(mainRoot);
        return true;
      }
      if (e.target.matches('input[data-iatf-step-es-iatf]')) {
        const chosenIdx = Number(e.target.getAttribute('data-iatf-step-es-iatf'));
        state.formDraft.pasos.forEach((p, idx) => {
          p.es_iatf = idx === chosenIdx;
        });
        return true;
      }
      if (e.target.matches('input[data-iatf-pick-female]')) {
        const aid = e.target.value;
        const set = new Set(Array.isArray(state.formDraft.hembras_ids) ? state.formDraft.hembras_ids : []);
        if (e.target.checked) set.add(aid);
        else set.delete(aid);
        state.formDraft.hembras_ids = Array.from(set);
        const row = e.target.closest('.bulk-row');
        if (row) row.classList.toggle('is-selected', e.target.checked);
        const cntEl = mainRoot.querySelector('#iatf-selected-count');
        if (cntEl) cntEl.textContent = String(state.formDraft.hembras_ids.length);
        const stockEl = mainRoot.querySelector('#iatf-stock-banner');
        if (stockEl) stockEl.innerHTML = renderStockBannerHTML(state.formDraft.hembras_ids.length, state.formDraft.lote_pajilla_default_id);
        return true;
      }
    }

    if (state.execState) {
      if (e.target.id === 'iatf-exec-fecha') {
        state.execState.fechaEjecucion = e.target.value;
        return true;
      }
      if (e.target.id === 'iatf-exclude-motivo') {
        state.execState.excludeMotivo = e.target.value;
        refreshExecListDOM(mainRoot);
        return true;
      }
      if (e.target.matches('input[data-iatf-step-check]')) {
        const aid = e.target.getAttribute('data-iatf-step-check');
        const set = new Set(state.execState.aplicadasIds);
        if (e.target.checked) set.add(aid);
        else set.delete(aid);
        state.execState.aplicadasIds = Array.from(set);
        const row = e.target.closest('.iatf-exec-row');
        if (row) row.classList.toggle('is-applied', e.target.checked);
        const cntEl = mainRoot.querySelector('#iatf-applied-count');
        if (cntEl) {
          const proto = getProtocolById(state.execState.protocoloId);
          if (proto) {
            const analysis = analyzeExecProtocol(proto, state.execState);
            const eligibleSet = new Set(analysis.eligibleIds);
            cntEl.textContent = String(state.execState.aplicadasIds.filter((id) => eligibleSet.has(id)).length);
          } else {
            const exclSet = new Set(state.execState.excluidas.map((x) => x.animal_id));
            cntEl.textContent = String(state.execState.aplicadasIds.filter((id) => !exclSet.has(id)).length);
          }
        }
        return true;
      }
      if (e.target.id === 'iatf-d10-fecha') {
        state.execState.d10Fecha = e.target.value;
        refreshExecListDOM(mainRoot);
        return true;
      }
      if (e.target.id === 'iatf-d10-lote') {
        state.execState.d10LotePajillaId = e.target.value || '';
        const { lote: nextLote, stock: nextStock } = getLoteStockInfo(state.execState.d10LotePajillaId);
        const stockNumEl = mainRoot.querySelector('#iatf-d10-stock-num');
        if (stockNumEl) stockNumEl.textContent = nextLote ? String(nextStock) : '—';
        const proto = getProtocolById(state.execState.protocoloId);
        if (proto) {
          const analysis = analyzeExecProtocol(proto, state.execState);
          const stepMeta = analysis.stepsMeta[state.execState.activeStepIndex] || analysis.iatfStep;
          const stockEl = mainRoot.querySelector('#iatf-d10-stock');
          if (stockEl && stepMeta) stockEl.innerHTML = renderStockBannerHTML(stepMeta.pendingCount, state.execState.d10LotePajillaId);
        }
        refreshExecListDOM(mainRoot);
        return true;
      }
      const customField = e.target.getAttribute('data-iatf-custom-field');
      if (customField && state.execState.customIaDraft) {
        if (customField === 'lote_pajilla_id' || customField === 'pajillas_usadas') {
          state.execState.customIaDraft[customField] = e.target.value;
          refreshExecListDOM(mainRoot);
          return true;
        }
      }
    }

    return false;
  }

  function handleSubmit(e) {
    if (e.target && e.target.id === 'form-iatf-create') {
      e.preventDefault();
      handleSaveCreate();
      return true;
    }
    return false;
  }

  function init(bridgeApi) {
    if (bridgeApi && typeof bridgeApi === 'object') {
      bridge = Object.assign({}, bridge, bridgeApi);
    }
  }

  // Referencia interna para evitar advertencias de helper no usado
  void sortStepListIndices;

  global.CG_IATF = Object.freeze({
    init,
    createDraft,
    initExecState,
    hasUnsavedChanges,
    discardUnsavedChanges,
    clearTimers,
    renderSectionHTML,
    renderCreatePanelHTML,
    renderExecPanelHTML,
    handleClick,
    handleInput,
    handleChange,
    handleSubmit,
    sanitizePajillasUsadas
  });
})(typeof window !== 'undefined' ? window : globalThis);
