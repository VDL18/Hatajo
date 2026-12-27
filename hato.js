/**
 * Control Ganadero — Módulo Hato (Inventario) (Fase 2)
 * Vistas: Lista y buscador, Registro/Edición con fotos comprimidas, Ficha detallada,
 *         Bajas/Ventas (sin borrado físico) y Grupos y lotes (con movimiento masivo).
 * Cero dependencias externas · ES6+ estándar · Rutas estrictamente relativas
 */
(function (global) {
  'use strict';

  const DB = global.CG_DB;
  if (!DB) {
    throw new Error('El módulo de base de datos (CG_DB) no está disponible para Hato.');
  }

  const FOTOS = global.CG_FOTOS;
  if (!FOTOS) {
    throw new Error('El módulo de fotografías (CG_FOTOS) no está disponible para Hato.');
  }

  const PHOTO_SCOPE_LISTA = FOTOS.SCOPES.LISTA;
  const PHOTO_SCOPE_FICHA = FOTOS.SCOPES.FICHA;
  const PHOTO_SCOPE_FORM = FOTOS.SCOPES.FORMULARIO;

  /* ========================================================================
     Constantes de Dominio
     ======================================================================== */

  const DEFAULT_LOTES = Object.freeze([
    'Vacas paridas',
    'Vacas horras',
    'Novillas',
    'Levante',
    'Toros'
  ]);
  const DEFAULT_LOTES_SEED_TIMESTAMP = '2020-01-01T00:00:00.000Z';

  const CATEGORIES_BY_SEX = Object.freeze({
    Hembra: ['Vaca', 'Novilla', 'Ternera'],
    Macho: ['Ternero', 'Novillo', 'Toro']
  });

  const ALL_CATEGORIES = Object.freeze([
    'Vaca',
    'Novilla',
    'Ternera',
    'Ternero',
    'Novillo',
    'Toro'
  ]);

  const BREED_OPTIONS = Object.freeze([
    'Brahman',
    'Cebú',
    'Simmental',
    'Cruce Simmental x Cebú',
    'Cruce Comercial'
  ]);

  const BAJA_TYPES = Object.freeze(['Vendido', 'Muerto', 'Descarte']);
  const LIST_PAGE_SIZE = 60;
  const SIN_LOTE_FILTER_TOKEN = '__SIN_LOTE__';
  const OTRAS_CATEGORIAS_FILTER_TOKEN = '__OTRAS_CATEGORIAS__';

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
    activeView: null,
    animals: [],
    animalsById: new Map(),
    primaryPhotoByAnimalId: new Map(),
    lotes: [],
    ultimoHierro: '',

    // Lista y buscador
    searchQuery: '',
    filterCategoria: 'Todas',
    filterLote: 'Todos',
    showInactive: false,
    filtersPanelOpen: false,
    visibleLimit: LIST_PAGE_SIZE,

    // Ficha detallada
    selectedAnimalId: null,
    fichaReturnView: 'hato-lista',
    fichaTab: 'identidad',
    fichaInlinePanel: null,
    fichaPhotos: [],
    fichaPhotosAnimalId: null,
    fichaPhotosLoading: false,
    fichaPhotosLoaded: false,
    fichaPhotosError: false,
    fichaPhotosErrorMsg: '',
    fichaNotice: '',
    lightboxPhotos: [],
    lightboxIndex: -1,

    // Formulario creación / edición
    editingAnimalId: null,
    isSavingAnimal: false,
    formDraft: null,
    formInitialSnapshot: '',
    initialPhotoSlotIds: { 1: null, 2: null, 3: null },
    pendingPhotoSlots: { 1: null, 2: null, 3: null },
    slotCompressing: { 1: false, 2: false, 3: false },
    duplicateConfirmedChapeta: '',
    duplicateWarningAnimal: null,
    formError: '',

    // Bajas / Ventas
    bajaFilterType: 'Todas',
    bajaSearch: '',
    bajasFiltersOpen: false,
    showNewBajaForm: false,
    confirmReactivateId: null,
    bajaNotice: '',

    // Grupos y lotes
    bulkMoveMode: false,
    bulkSourceLote: 'Todos',
    bulkSearch: '',
    bulkDestLote: '',
    bulkSelectedIds: new Set(),
    lotesNewPanelOpen: false,
    renamingLote: null,
    lotesNotice: '',
    lotesError: ''
  };

  let searchDebounceTimer = null;
  let bajaSearchDebounceTimer = null;
  let bulkSearchDebounceTimer = null;
  let listObserver = null;
  let currentFilteredAnimals = [];
  let renderedListCount = 0;
  let lastTriggerButtonForLightbox = null;
  let delegatedOutletEl = null;
  let activeOutletClick = null;
  let activeOutletChange = null;
  let fichaPhotosRequestSeq = 0;
  let draftPhotoSeq = 0;

  /* ========================================================================
     Utilidades de Texto, Fechas, Edad y Moneda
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

  function getTodayLocalISO() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function parseLocalDateOnly(isoDate) {
    if (typeof isoDate !== 'string') return null;
    const match = isoDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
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
    return dt;
  }

  function formatDateDisplay(isoDate) {
    const dt = parseLocalDateOnly(isoDate);
    if (!dt) return isoDate ? String(isoDate) : '';
    return dt.toLocaleDateString('es-CO', {
      year: 'numeric',
      month: 'short',
      day: '2-digit'
    });
  }

  function formatShortDateFromISO(isoString) {
    if (!isoString) return 'Sin fecha';
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return 'Sin fecha';
    return d.toLocaleDateString('es-CO', {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    });
  }

  function calculateApproxAge(fechaNacimiento, compact = false) {
    if (!fechaNacimiento) return '';
    const birth = parseLocalDateOnly(fechaNacimiento);
    if (!birth) return '';

    const today = new Date();
    const todayMidnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const diffMs = todayMidnight.getTime() - birth.getTime();
    if (diffMs < 0) return 'Fecha futura';

    const totalDays = Math.floor(diffMs / 86400000);
    if (totalDays === 0) return compact ? '0 d' : 'Recién nacido';
    if (totalDays < 30) {
      if (compact) return `${totalDays} d`;
      return totalDays === 1 ? '1 día' : `${totalDays} días`;
    }

    let years = todayMidnight.getFullYear() - birth.getFullYear();
    let months = todayMidnight.getMonth() - birth.getMonth();
    const dayDiff = todayMidnight.getDate() - birth.getDate();

    if (dayDiff < 0) {
      months -= 1;
    }
    if (months < 0) {
      years -= 1;
      months += 12;
    }
    if (years < 0) {
      years = 0;
      months = Math.floor(totalDays / 30);
    }

    if (years === 0) {
      const m = Math.max(1, months);
      if (compact) return `${m} m`;
      return m === 1 ? '1 mes' : `${m} meses`;
    }

    if (months === 0) {
      if (compact) return `${years} a`;
      return years === 1 ? '1 año' : `${years} años`;
    }

    if (compact) {
      return `${years} a ${months} m`;
    }
    const yLabel = years === 1 ? '1 año' : `${years} años`;
    const mLabel = months === 1 ? '1 mes' : `${months} meses`;
    return `${yLabel} y ${mLabel}`;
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

  function buildSearchText(animal) {
    return normalizeSearchText([
      animal.chapeta,
      animal.nombre,
      animal.hierro,
      animal.raza,
      animal.lote,
      animal.categoria,
      animal.sexo,
      animal.estado,
      animal.madre,
      animal.padre,
      animal.motivo_baja,
      animal.observaciones
    ].filter(Boolean).join(' '));
  }

  function sanitizeLotesArray(raw) {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const out = [];
    raw.forEach((item) => {
      const clean = String(item === null || typeof item === 'undefined' ? '' : item).trim();
      if (!clean) return;
      const key = normalizeSearchText(clean);
      if (seen.has(key)) return;
      seen.add(key);
      out.push(clean);
    });
    return out;
  }

  function getEffectiveLotes() {
    const seen = new Set();
    const out = [];
    const push = (name) => {
      const clean = String(name || '').trim();
      if (!clean) return;
      const key = normalizeSearchText(clean);
      if (seen.has(key)) return;
      seen.add(key);
      out.push(clean);
    };
    state.lotes.forEach(push);
    state.animals.forEach((a) => {
      if (a.estado === 'Activo' && a.lote) push(a.lote);
    });
    return out;
  }

  function getEstadoBadgeClass(estado) {
    if (estado === 'Vendido') return 'estado-badge estado-badge--vendido';
    if (estado === 'Muerto') return 'estado-badge estado-badge--muerto';
    if (estado === 'Descarte') return 'estado-badge estado-badge--descarte';
    return 'estado-badge estado-badge--activo';
  }

  function isStandardCategory(cat) {
    return ALL_CATEGORIES.includes(cat);
  }

  function getSlotPreviewUrl(slot) {
    if (!slot || slot.status === 'removed') return '';
    if (slot.status === 'existing' && slot.existingId && slot.blob instanceof Blob) {
      return FOTOS.getOrCreateUrl({
        id: slot.existingId,
        blob: slot.blob,
        updated_at: slot.updated_at || ''
      }, PHOTO_SCOPE_FORM);
    }
    if (slot.status === 'new' && slot.previewKey && slot.blob instanceof Blob) {
      return FOTOS.getOrCreateUrl({
        id: slot.previewKey,
        blob: slot.blob,
        updated_at: slot.updated_at || ''
      }, PHOTO_SCOPE_FORM);
    }
    return slot.previewUrl || '';
  }

  function revokePendingSlotPreview(slotObj) {
    if (!slotObj) return;
    if (slotObj.previewKey) {
      FOTOS.revokeInScope(PHOTO_SCOPE_FORM, slotObj.previewKey);
    } else if (slotObj.existingId) {
      FOTOS.revokeInScope(PHOTO_SCOPE_FORM, slotObj.existingId);
    } else if (slotObj.previewUrl) {
      FOTOS.revokeObjectUrl(slotObj.previewUrl);
    }
  }

  function resetPendingPhotoSlots() {
    FOTOS.revokeScope(PHOTO_SCOPE_FORM);
    [1, 2, 3].forEach((n) => {
      state.pendingPhotoSlots[n] = null;
      state.slotCompressing[n] = false;
    });
  }

  function releaseFichaPhotos() {
    fichaPhotosRequestSeq += 1;
    FOTOS.revokeScope(PHOTO_SCOPE_FICHA);
    state.fichaPhotos = [];
    state.fichaPhotosAnimalId = null;
    state.fichaPhotosLoaded = false;
    state.fichaPhotosLoading = false;
    state.fichaPhotosError = false;
    state.fichaPhotosErrorMsg = '';
  }

  /* ========================================================================
     Carga y Sincronización con ControlGanaderoDB
     ======================================================================== */

  async function ensureLotesSeeded() {
    const entry = await DB.getById('config', 'lotes');
    if (entry && Array.isArray(entry.valor)) {
      return sanitizeLotesArray(entry.valor);
    }
    const seed = Array.from(DEFAULT_LOTES);
    await DB.put('config', {
      clave: 'lotes',
      valor: seed,
      created_at: DEFAULT_LOTES_SEED_TIMESTAMP,
      updated_at: DEFAULT_LOTES_SEED_TIMESTAMP
    }, { preserveTimestamps: true });
    return seed;
  }

  function normalizeAnimalForState(a) {
    return Object.assign({}, a, {
      estado: a.estado || 'Activo',
      lote: typeof a.lote === 'string' ? a.lote.trim() : '',
      _searchText: buildSearchText(a)
    });
  }

  function upsertAnimalInMemory(savedAnimal) {
    if (!savedAnimal || !savedAnimal.id) return;
    const normalized = normalizeAnimalForState(savedAnimal);
    const idx = state.animals.findIndex((a) => a && a.id === normalized.id);
    if (idx >= 0) {
      state.animals[idx] = normalized;
    } else {
      state.animals.push(normalized);
    }
    state.animals.sort(compareChapeta);
    state.animalsById.set(normalized.id, normalized);
    if (normalized.estado !== 'Activo') {
      state.bulkSelectedIds.delete(normalized.id);
    }
  }

  function pruneUnusedPhotoUrls(primaryMap) {
    const keepListaIds = new Set();
    primaryMap.forEach((photo) => {
      if (photo && photo.id) keepListaIds.add(String(photo.id));
    });
    FOTOS.pruneScope(PHOTO_SCOPE_LISTA, keepListaIds);

    if (state.activeView === 'hato-ficha' && state.fichaPhotosAnimalId === state.selectedAnimalId) {
      const keepFichaIds = new Set();
      state.fichaPhotos.forEach((photo) => {
        if (photo && photo.id) keepFichaIds.add(String(photo.id));
      });
      FOTOS.pruneScope(PHOTO_SCOPE_FICHA, keepFichaIds);
    } else {
      FOTOS.revokeScope(PHOTO_SCOPE_FICHA);
    }
  }

  async function refreshAnimalPhotosInMemory(animalId) {
    if (!animalId) return;
    const photos = await DB.getByIndex('fotos', 'animal_id', animalId);
    const sorted = FOTOS.sortPhotosByOrder(photos);

    const prevPrimary = state.primaryPhotoByAnimalId.get(animalId);
    if (sorted.length > 0) {
      state.primaryPhotoByAnimalId.set(animalId, sorted[0]);
      if (prevPrimary && prevPrimary.id && prevPrimary.id !== sorted[0].id) {
        FOTOS.revokeInScope(PHOTO_SCOPE_LISTA, prevPrimary.id);
      }
    } else {
      state.primaryPhotoByAnimalId.delete(animalId);
      if (prevPrimary && prevPrimary.id) {
        FOTOS.revokeInScope(PHOTO_SCOPE_LISTA, prevPrimary.id);
      }
    }

    if (state.selectedAnimalId === animalId) {
      const prevIds = new Set(state.fichaPhotos.map((p) => (p && p.id ? String(p.id) : '')).filter(Boolean));
      const nextIds = new Set(sorted.map((p) => (p && p.id ? String(p.id) : '')).filter(Boolean));
      prevIds.forEach((id) => {
        if (!nextIds.has(id)) FOTOS.revokeInScope(PHOTO_SCOPE_FICHA, id);
      });
      state.fichaPhotos = sorted;
      state.fichaPhotosAnimalId = animalId;
      state.fichaPhotosLoaded = true;
      state.fichaPhotosError = false;
      state.fichaPhotosErrorMsg = '';
    }
  }

  async function reloadFromDB(options = {}) {
    const shouldLoadPhotos = typeof options.includePhotos === 'boolean'
      ? options.includePhotos
      : !state.loaded;

    const tasks = [
      DB.getAll('animales'),
      ensureLotesSeeded(),
      DB.getConfigValue('ultimo_hierro', '')
    ];
    if (shouldLoadPhotos) {
      tasks.push(DB.getPrimaryPhotosMap());
    }

    const results = await Promise.all(tasks);
    const rawAnimals = results[0];
    const lotesList = results[1];
    const hierroVal = results[2];
    const nextPrimaryPhotos = shouldLoadPhotos ? results[3] : null;

    const normalizedAnimals = (rawAnimals || []).map(normalizeAnimalForState);
    normalizedAnimals.sort(compareChapeta);

    const byId = new Map();
    normalizedAnimals.forEach((a) => {
      if (a && a.id) byId.set(a.id, a);
    });

    state.animals = normalizedAnimals;
    state.animalsById = byId;
    state.lotes = lotesList;
    state.ultimoHierro = typeof hierroVal === 'string' ? hierroVal : '';

    if (shouldLoadPhotos && nextPrimaryPhotos instanceof Map) {
      state.primaryPhotoByAnimalId = nextPrimaryPhotos;
      pruneUnusedPhotoUrls(nextPrimaryPhotos);
      if (state.selectedAnimalId && state.fichaPhotosAnimalId === state.selectedAnimalId) {
        state.fichaPhotosLoaded = false;
        state.fichaPhotosError = false;
        state.fichaPhotosErrorMsg = '';
      }
    } else {
      Array.from(state.primaryPhotoByAnimalId.keys()).forEach((animalId) => {
        if (!byId.has(animalId)) {
          const orphan = state.primaryPhotoByAnimalId.get(animalId);
          state.primaryPhotoByAnimalId.delete(animalId);
          if (orphan && orphan.id) FOTOS.revokeInScope(PHOTO_SCOPE_LISTA, orphan.id);
        }
      });
    }

    state.loaded = true;

    // Limpiar selección masiva de IDs que ya no sean activos
    Array.from(state.bulkSelectedIds).forEach((id) => {
      const a = byId.get(id);
      if (!a || a.estado !== 'Activo') {
        state.bulkSelectedIds.delete(id);
      }
    });
  }

  async function ensureSeededAndLoaded(force = false) {
    if (!state.loaded || force) {
      await reloadFromDB({ includePhotos: true });
    }
  }

  function invalidateCache() {
    state.loaded = false;
  }

  function findActiveDuplicateByChapeta(chapeta, excludeId = null) {
    const target = DB.normalizeChapeta(chapeta);
    if (!target) return null;
    return state.animals.find((a) => (
      a &&
      !a.deleted &&
      a.estado === 'Activo' &&
      a.id !== excludeId &&
      DB.normalizeChapeta(a.chapeta) === target
    )) || null;
  }

  function getActiveCountsByLote() {
    const counts = new Map();
    let sinLote = 0;
    state.animals.forEach((a) => {
      if (a.estado !== 'Activo') return;
      const loteName = (a.lote || '').trim();
      if (!loteName) {
        sinLote += 1;
        return;
      }
      counts.set(loteName, (counts.get(loteName) || 0) + 1);
    });
    return { counts, sinLote };
  }

  /* ========================================================================
     Control de Estado de Navegación / Modos (API llamada desde app.js)
     ======================================================================== */

  function init(hostApi) {
    if (hostApi && typeof hostApi === 'object') {
      host = Object.assign({}, host, hostApi);
    }
  }

  function createEmptyDraft() {
    return {
      chapeta: '',
      nombre: '',
      sexo: 'Hembra',
      categoria: 'Vaca',
      razaPreset: 'Brahman',
      razaCustom: '',
      fecha_nacimiento: '',
      hierro: state.ultimoHierro || '',
      lote: state.lotes[0] || '',
      madre_id: '',
      madre: '',
      padre_id: '',
      padre: '',
      estado: 'Activo',
      observaciones: ''
    };
  }

  function buildFormDraftSnapshot(draft) {
    if (!draft || typeof draft !== 'object') return '';
    return JSON.stringify({
      chapeta: String(draft.chapeta || ''),
      nombre: String(draft.nombre || ''),
      sexo: String(draft.sexo || ''),
      categoria: String(draft.categoria || ''),
      razaPreset: String(draft.razaPreset || ''),
      razaCustom: String(draft.razaCustom || ''),
      fecha_nacimiento: String(draft.fecha_nacimiento || ''),
      hierro: String(draft.hierro || ''),
      lote: String(draft.lote || ''),
      madre_id: String(draft.madre_id || ''),
      madre: String(draft.madre || ''),
      padre_id: String(draft.padre_id || ''),
      padre: String(draft.padre || ''),
      observaciones: String(draft.observaciones || '')
    });
  }

  function hasPendingPhotoChanges() {
    for (let n = 1; n <= 3; n += 1) {
      if (state.slotCompressing[n]) return true;
      const slot = state.pendingPhotoSlots[n];
      if (!slot && state.initialPhotoSlotIds[n]) return true;
      if (slot && (slot.status === 'new' || slot.status === 'removed')) return true;
    }
    return false;
  }

  function isFormDirty() {
    if (!state.formDraft) return false;
    if (document.getElementById('form-animal')) {
      syncDraftFromFormDOM();
    }
    if (hasPendingPhotoChanges()) return true;
    return buildFormDraftSnapshot(state.formDraft) !== state.formInitialSnapshot;
  }

  function discardFormChanges() {
    resetPendingPhotoSlots();
    state.editingAnimalId = null;
    state.formDraft = null;
    state.formInitialSnapshot = '';
    state.initialPhotoSlotIds = { 1: null, 2: null, 3: null };
    state.duplicateConfirmedChapeta = '';
    state.duplicateWarningAnimal = null;
    state.formError = '';
  }

  function prepareCreateMode() {
    state.editingAnimalId = null;
    state.formDraft = createEmptyDraft();
    state.duplicateConfirmedChapeta = '';
    state.duplicateWarningAnimal = null;
    state.formError = '';
    resetPendingPhotoSlots();
    state.initialPhotoSlotIds = { 1: null, 2: null, 3: null };
    state.formInitialSnapshot = buildFormDraftSnapshot(state.formDraft);
  }

  async function prepareEditMode(animalId) {
    await ensureSeededAndLoaded();
    const animal = state.animalsById.get(animalId);
    if (!animal) {
      host.showToast('No se encontró el animal solicitado.');
      return false;
    }

    const rawRaza = String(animal.raza || '').trim();
    let razaPreset = 'Brahman';
    let razaCustom = '';
    if (!rawRaza) {
      razaPreset = 'Brahman';
    } else if (BREED_OPTIONS.includes(rawRaza)) {
      razaPreset = rawRaza;
    } else {
      razaPreset = 'Otra';
      razaCustom = rawRaza === 'Otra' ? '' : rawRaza;
    }

    const sexo = animal.sexo === 'Macho' ? 'Macho' : 'Hembra';
    const allowedCats = CATEGORIES_BY_SEX[sexo];
    const categoria = allowedCats.includes(animal.categoria) ? animal.categoria : allowedCats[0];

    state.editingAnimalId = animal.id;
    state.duplicateConfirmedChapeta = '';
    state.duplicateWarningAnimal = null;
    state.formError = '';
    state.formDraft = {
      chapeta: animal.chapeta || '',
      nombre: animal.nombre || '',
      sexo,
      categoria,
      razaPreset,
      razaCustom,
      fecha_nacimiento: animal.fecha_nacimiento || '',
      hierro: animal.hierro || '',
      lote: animal.lote || '',
      madre_id: animal.madre_id || '',
      madre: animal.madre || '',
      padre_id: animal.padre_id || '',
      padre: animal.padre || '',
      estado: animal.estado || 'Activo',
      observaciones: animal.observaciones || ''
    };

    resetPendingPhotoSlots();
    try {
      const photos = await DB.getByIndex('fotos', 'animal_id', animal.id);
      const sorted = FOTOS.sortPhotosByOrder(photos);
      sorted.forEach((p, idx) => {
        const slotNum = (Number(p.orden) >= 1 && Number(p.orden) <= 3) ? Number(p.orden) : (idx + 1);
        if (slotNum >= 1 && slotNum <= 3 && !state.pendingPhotoSlots[slotNum]) {
          state.pendingPhotoSlots[slotNum] = {
            status: 'existing',
            existingId: p.id,
            updated_at: p.updated_at || '',
            blob: p.blob || null,
            mime: p.mime || (p.blob ? p.blob.type : 'image/webp'),
            size_bytes: p.size_bytes || (p.blob ? p.blob.size : 0),
            width: p.width || 0,
            height: p.height || 0,
            previewUrl: FOTOS.getOrCreateUrl(p, PHOTO_SCOPE_FORM)
          };
        }
      });
    } catch (err) {
      host.reportError(err, 'No se pudieron cargar las fotos del animal');
    }
    state.initialPhotoSlotIds = {
      1: state.pendingPhotoSlots[1] ? state.pendingPhotoSlots[1].existingId : null,
      2: state.pendingPhotoSlots[2] ? state.pendingPhotoSlots[2].existingId : null,
      3: state.pendingPhotoSlots[3] ? state.pendingPhotoSlots[3].existingId : null
    };
    state.formInitialSnapshot = buildFormDraftSnapshot(state.formDraft);
    return true;
  }

  function setSelectedAnimalId(animalId, returnView, options = {}) {
    const nextId = animalId || null;
    const changedAnimal = state.selectedAnimalId !== nextId ||
      Boolean(state.fichaPhotosAnimalId && state.fichaPhotosAnimalId !== nextId);

    state.selectedAnimalId = nextId;
    if (returnView === 'hato-lista' || returnView === 'hato-bajas') {
      state.fichaReturnView = returnView;
    }
    if (options && options.tab) {
      state.fichaTab = getValidFichaTab(options.tab);
    } else if (changedAnimal) {
      state.fichaTab = 'identidad';
    }
    state.fichaInlinePanel = null;
    state.fichaNotice = '';
    if (changedAnimal) {
      releaseFichaPhotos();
      if (global.CG_PESAJES && typeof global.CG_PESAJES.resetFichaState === 'function') {
        global.CG_PESAJES.resetFichaState();
      }
      if (global.CG_SANIDAD && typeof global.CG_SANIDAD.resetFichaState === 'function') {
        global.CG_SANIDAD.resetFichaState();
      }
    }
  }

  function getSelectedAnimalId() {
    return state.selectedAnimalId;
  }

  function getFichaReturnView() {
    return state.fichaReturnView || 'hato-lista';
  }

  function getEditingAnimalId() {
    return state.editingAnimalId;
  }

  function hasFormDraft() {
    return Boolean(state.formDraft);
  }

  async function loadFichaPhotos(animalId) {
    if (!animalId) return;
    const reqSeq = (fichaPhotosRequestSeq += 1);
    state.fichaPhotosLoading = true;
    try {
      const photos = await DB.getByIndex('fotos', 'animal_id', animalId);
      const sorted = FOTOS.sortPhotosByOrder(photos);
      if (reqSeq !== fichaPhotosRequestSeq || state.activeView !== 'hato-ficha' || state.selectedAnimalId !== animalId) {
        return;
      }
      state.fichaPhotos = sorted;
      state.fichaPhotosAnimalId = animalId;
      state.fichaPhotosLoaded = true;
      state.fichaPhotosError = false;
      state.fichaPhotosErrorMsg = '';
    } catch (err) {
      if (reqSeq !== fichaPhotosRequestSeq || state.activeView !== 'hato-ficha' || state.selectedAnimalId !== animalId) {
        return;
      }
      state.fichaPhotos = [];
      state.fichaPhotosAnimalId = animalId;
      state.fichaPhotosLoaded = true;
      state.fichaPhotosError = true;
      state.fichaPhotosErrorMsg = err && err.message
        ? err.message
        : 'No se pudieron leer las fotos desde el almacenamiento local.';
      host.reportError(err, 'Error cargando galería de fotos');
    } finally {
      if (reqSeq === fichaPhotosRequestSeq) {
        state.fichaPhotosLoading = false;
      }
    }
  }

  function applyLoteFilterAndOpenList(loteName) {
    state.filterLote = loteName;
    state.filterCategoria = 'Todas';
    state.searchQuery = '';
    state.showInactive = false;
    state.visibleLimit = LIST_PAGE_SIZE;
    host.navigateToView('hato-lista', { forceRender: true });
  }

  function applyCategoriaFilterAndOpenList(categoria) {
    if (categoria === 'Otras' || categoria === OTRAS_CATEGORIAS_FILTER_TOKEN) {
      state.filterCategoria = OTRAS_CATEGORIAS_FILTER_TOKEN;
    } else {
      state.filterCategoria = categoria || 'Todas';
    }
    state.filterLote = 'Todos';
    state.searchQuery = '';
    state.showInactive = false;
    state.visibleLimit = LIST_PAGE_SIZE;
    host.navigateToView('hato-lista', { forceRender: true });
  }

  function getHerdSummary() {
    const categoryOrder = [
      { key: 'Vaca', label: 'Vacas', colorVar: '--chart-vaca' },
      { key: 'Novilla', label: 'Novillas', colorVar: '--chart-novilla' },
      { key: 'Ternera', label: 'Terneras', colorVar: '--chart-ternera' },
      { key: 'Ternero', label: 'Terneros', colorVar: '--chart-ternero' },
      { key: 'Novillo', label: 'Novillos', colorVar: '--chart-novillo' },
      { key: 'Toro', label: 'Toros', colorVar: '--chart-toro' }
    ];
    const countsByKey = new Map();
    categoryOrder.forEach((c) => countsByKey.set(c.key, 0));
    let otherCount = 0;
    let totalActive = 0;
    let totalInactive = 0;

    state.animals.forEach((a) => {
      if (a.estado === 'Activo') {
        totalActive += 1;
        if (isStandardCategory(a.categoria) && countsByKey.has(a.categoria)) {
          countsByKey.set(a.categoria, countsByKey.get(a.categoria) + 1);
        } else {
          otherCount += 1;
        }
      } else {
        totalInactive += 1;
      }
    });

    const byCategory = categoryOrder.map((c) => ({
      key: c.key,
      label: c.label,
      colorVar: c.colorVar,
      count: countsByKey.get(c.key) || 0
    }));

    if (otherCount > 0) {
      byCategory.push({
        key: 'Otras',
        label: 'Otras',
        colorVar: '--chart-otras',
        count: otherCount
      });
    }

    const totalLotes = getEffectiveLotes().length;
    return { totalActive, totalInactive, totalLotes, byCategory };
  }

  /* ========================================================================
     Lightbox de Pantalla Completa para Fotos
     ======================================================================== */

  function isLightboxOpen() {
    const el = document.getElementById('photo-lightbox');
    return Boolean(el && !el.hidden);
  }

  function renderLightboxContent() {
    const el = document.getElementById('photo-lightbox');
    if (!el || state.lightboxPhotos.length === 0 || state.lightboxIndex < 0) return;

    const total = state.lightboxPhotos.length;
    const item = state.lightboxPhotos[state.lightboxIndex];
    const metaParts = [
      item.label || `Foto ${state.lightboxIndex + 1} de ${total}`
    ];
    if (item.size_bytes) metaParts.push(FOTOS.formatBytesKB(item.size_bytes));
    if (item.mime) metaParts.push(FOTOS.getPhotoFormatLabel(item.mime));

    el.innerHTML = `
      <div class="lightbox__header">
        <span class="lightbox__caption">${esc(metaParts.join(' · '))}</span>
        <button type="button" id="btn-lightbox-close" class="btn btn--secondary lightbox__close-btn" aria-label="Cerrar foto ampliada">
          Cerrar ✕
        </button>
      </div>
      <div class="lightbox__stage" data-lightbox-backdrop="1">
        <img class="lightbox__img" src="${esc(item.url)}" alt="${esc(item.label || 'Fotografía del animal')}">
      </div>
      ${total > 1 ? `
        <div class="lightbox__footer">
          <button type="button" id="btn-lightbox-prev" class="btn btn--secondary lightbox__nav-btn" aria-label="Foto anterior">← Anterior</button>
          <span class="lightbox__counter">${state.lightboxIndex + 1} / ${total}</span>
          <button type="button" id="btn-lightbox-next" class="btn btn--secondary lightbox__nav-btn" aria-label="Foto siguiente">Siguiente →</button>
        </div>
      ` : ''}
    `;

    const closeBtn = el.querySelector('#btn-lightbox-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => closeLightbox());
      closeBtn.focus();
    }
    const backdrop = el.querySelector('[data-lightbox-backdrop]');
    if (backdrop) {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) closeLightbox();
      });
    }
    const prevBtn = el.querySelector('#btn-lightbox-prev');
    if (prevBtn) {
      prevBtn.addEventListener('click', () => {
        state.lightboxIndex = (state.lightboxIndex - 1 + total) % total;
        renderLightboxContent();
      });
    }
    const nextBtn = el.querySelector('#btn-lightbox-next');
    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        state.lightboxIndex = (state.lightboxIndex + 1) % total;
        renderLightboxContent();
      });
    }
  }

  function openLightbox(photos, index, triggerEl) {
    const el = document.getElementById('photo-lightbox');
    if (!el || !Array.isArray(photos) || photos.length === 0) return;

    const wasOpen = isLightboxOpen();
    lastTriggerButtonForLightbox = triggerEl || null;
    state.lightboxPhotos = photos;
    state.lightboxIndex = Math.max(0, Math.min(index, photos.length - 1));
    el.hidden = false;
    document.body.classList.add('lightbox-open');
    renderLightboxContent();

    if (!wasOpen && typeof host.pushOverlay === 'function') {
      host.pushOverlay('lightbox', (opts) => closeLightbox(opts));
    }
  }

  function closeLightbox(options = {}) {
    const el = document.getElementById('photo-lightbox');
    if (!el || el.hidden) return;
    el.hidden = true;
    el.innerHTML = '';
    state.lightboxPhotos = [];
    state.lightboxIndex = -1;
    document.body.classList.remove('lightbox-open');
    if (lastTriggerButtonForLightbox && typeof lastTriggerButtonForLightbox.focus === 'function') {
      try { lastTriggerButtonForLightbox.focus(); } catch (_e) { /* noop */ }
    }
    lastTriggerButtonForLightbox = null;

    if (!(options && options.fromPopState) && typeof host.notifyOverlayClosed === 'function') {
      host.notifyOverlayClosed('lightbox', { syncHistory: !(options && options.syncHistory === false) });
    }
  }

  /* ========================================================================
     Vista 1 — Lista y Buscador de Animales (hato-lista)
     ======================================================================== */

  function getFilteredAnimalsForList() {
    const q = normalizeSearchText(state.searchQuery);
    const cat = state.filterCategoria;
    const lote = state.filterLote;
    const showInactive = state.showInactive;

    let totalActive = 0;
    let totalInactive = 0;
    const matched = [];

    for (let i = 0; i < state.animals.length; i += 1) {
      const a = state.animals[i];
      const isActive = a.estado === 'Activo';
      if (isActive) {
        totalActive += 1;
      } else {
        totalInactive += 1;
      }

      if (!showInactive && !isActive) continue;
      if (cat === OTRAS_CATEGORIAS_FILTER_TOKEN) {
        if (isStandardCategory(a.categoria)) continue;
      } else if (cat !== 'Todas' && a.categoria !== cat) {
        continue;
      }

      if (lote === SIN_LOTE_FILTER_TOKEN) {
        if ((a.lote || '').trim() !== '') continue;
      } else if (lote !== 'Todos') {
        if ((a.lote || '').trim() !== lote) continue;
      }

      if (q && !a._searchText.includes(q)) continue;
      matched.push(a);
    }

    return { matched, totalActive, totalInactive };
  }

  function buildTagIconSVG(cls = '') {
    const classAttr = cls ? ` class="${cls}"` : '';
    return `
      <svg${classAttr} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M9.5 3.5Q9.5 2.5 10.5 2.5H13.5Q14.5 2.5 14.5 3.5L15 7.5L18 10Q19 10.8 19 12.2V19Q19 21 17 21H7Q5 21 5 19V12.2Q5 10.8 6 10L9 7.5Z"/>
        <circle cx="12" cy="6" r="1.15" fill="currentColor" stroke="none"/>
        <line x1="9" y1="13.5" x2="15" y2="13.5"/>
        <line x1="10.5" y1="16.8" x2="13.5" y2="16.8"/>
      </svg>
    `;
  }

  function buildCycleIconSVG(cls = '') {
    const classAttr = cls ? ` class="${cls}"` : '';
    return `
      <svg${classAttr} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/>
        <line x1="8" y1="3" x2="8" y2="7"/>
        <line x1="16" y1="3" x2="16" y2="7"/>
        <line x1="3.5" y1="9.5" x2="20.5" y2="9.5"/>
        <path d="M12 12.2c1.7 2 2.5 3.1 2.5 4.2a2.5 2.5 0 0 1-5 0c0-1.1.8-2.2 2.5-4.2z"/>
      </svg>
    `;
  }

  function buildWeightIconSVG(cls = '') {
    const classAttr = cls ? ` class="${cls}"` : '';
    return `
      <svg${classAttr} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <line x1="4" y1="20" x2="20" y2="20"/>
        <rect x="5.5" y="13" width="3.2" height="7" rx="1"/>
        <rect x="10.4" y="9" width="3.2" height="11" rx="1"/>
        <rect x="15.3" y="5" width="3.2" height="15" rx="1"/>
      </svg>
    `;
  }

  function buildHealthIconSVG(cls = '') {
    const classAttr = cls ? ` class="${cls}"` : '';
    return `
      <svg${classAttr} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M17.5 3.5l3 3"/>
        <path d="M19 5l-3 3"/>
        <path d="M13.5 5.5l5 5"/>
        <path d="M14.5 6.5L7 14l-1.5 4.5L10 17l7.5-7.5"/>
        <path d="M5.5 18.5L3 21"/>
        <path d="M10 11l1.5 1.5"/>
        <path d="M12 9l1.5 1.5"/>
      </svg>
    `;
  }

  function buildCowPlaceholderSVG() {
    return buildTagIconSVG('animal-card__placeholder-svg');
  }

  function buildAnimalCardHTML(a) {
    const primaryPhoto = state.primaryPhotoByAnimalId.get(a.id);
    const thumbUrl = primaryPhoto ? FOTOS.getOrCreateUrl(primaryPhoto, PHOTO_SCOPE_LISTA) : '';
    const ageCompact = calculateApproxAge(a.fecha_nacimiento, true);
    const isInactive = a.estado !== 'Activo';
    const loteLabel = a.lote ? a.lote : 'Sin lote';

    return `
      <button type="button" class="animal-card${isInactive ? ' animal-card--inactive' : ''}" data-open-ficha="${esc(a.id)}">
        <div class="animal-card__thumb">
          ${thumbUrl
            ? `<img src="${esc(thumbUrl)}" alt="Foto de chapeta ${esc(a.chapeta)}" loading="lazy" decoding="async">`
            : buildCowPlaceholderSVG()}
        </div>
        <div class="animal-card__body">
          <div class="animal-card__top">
            <span class="animal-card__chapeta">#${esc(a.chapeta)}</span>
            ${a.nombre ? `<span class="animal-card__nombre">${esc(a.nombre)}</span>` : ''}
            ${isInactive ? `<span class="${getEstadoBadgeClass(a.estado)}">${esc(a.estado)}</span>` : ''}
          </div>
          <div class="animal-card__meta">
            <span class="meta-pill meta-pill--cat">${esc(a.categoria || 'Sin cat.')}</span>
            ${a.raza ? `<span class="meta-pill">${esc(a.raza)}</span>` : ''}
            <span class="meta-pill meta-pill--lote">${esc(loteLabel)}</span>
            ${ageCompact ? `<span class="meta-pill meta-pill--age">${esc(ageCompact)}</span>` : ''}
          </div>
        </div>
        <svg class="animal-card__chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline points="9 6 15 12 9 18"/>
        </svg>
      </button>
    `;
  }

  function getActiveListFiltersCount() {
    let count = 0;
    if (state.filterCategoria !== 'Todas') count += 1;
    if (state.filterLote !== 'Todos') count += 1;
    if (state.showInactive) count += 1;
    return count;
  }

  function renderActiveFiltersBarHTML() {
    const chips = [];
    if (state.filterCategoria !== 'Todas') {
      const catLabel = state.filterCategoria === OTRAS_CATEGORIAS_FILTER_TOKEN
        ? 'Otras'
        : state.filterCategoria;
      chips.push(
        `<button type="button" class="chip-link" data-clear-filter="categoria" aria-label="Quitar filtro de categoría ${esc(catLabel)}">Categoría: ${esc(catLabel)} ✕</button>`
      );
    }
    if (state.filterLote !== 'Todos') {
      const loteLabel = state.filterLote === SIN_LOTE_FILTER_TOKEN
        ? 'Sin lote asignado'
        : state.filterLote;
      chips.push(
        `<button type="button" class="chip-link" data-clear-filter="lote" aria-label="Quitar filtro de lote ${esc(loteLabel)}">Lote: ${esc(loteLabel)} ✕</button>`
      );
    }
    if (state.showInactive) {
      chips.push(
        '<button type="button" class="chip-link" data-clear-filter="inactive" aria-label="Ocultar animales inactivos">Incluye inactivos ✕</button>'
      );
    }
    if (chips.length === 0) return '';
    return `${chips.join('')}<button type="button" class="btn-link" data-action="clear-list-filters" style="margin-left: 6px;">Limpiar filtros</button>`;
  }

  function renderListaResultsInner() {
    const { matched, totalActive, totalInactive } = getFilteredAnimalsForList();
    currentFilteredAnimals = matched;
    const slice = matched.slice(0, state.visibleLimit);
    renderedListCount = slice.length;
    const remaining = Math.max(0, matched.length - slice.length);
    const activeFiltersCount = getActiveListFiltersCount();

    const hasFilters = Boolean(state.searchQuery.trim() || activeFiltersCount > 0);

    const countText = state.showInactive
      ? `Mostrando <strong>${matched.length}</strong> (${totalActive} activos · con bajas)`
      : `Mostrando <strong>${matched.length}</strong> de <strong>${totalActive}</strong> activos`;

    let cardsHTML = '';
    if (state.animals.length === 0) {
      cardsHTML = `
        <div class="field-card empty-state">
          <h2 class="empty-state__title">Aún no hay animales registrados</h2>
          <p class="empty-state__desc">Toque <strong>+ Nuevo animal</strong> en la parte superior para registrar su primer bovino con chapeta, categoría, lote y hasta 3 fotos comprimidas offline.</p>
        </div>
      `;
    } else if (matched.length === 0) {
      cardsHTML = `
        <div class="field-card empty-state">
          <h2 class="empty-state__title">Sin coincidencias</h2>
          <p class="empty-state__desc">
            No se encontraron animales con los filtros actuales${!state.showInactive && totalInactive > 0 ? `. Hay ${totalInactive} inactivo(s) oculto(s).` : '.'}
          </p>
          <div class="btn-row" style="justify-content:center;">
            <button type="button" class="btn btn--secondary btn--sm" data-action="clear-list-filters">Limpiar filtros</button>
          </div>
        </div>
      `;
    } else {
      cardsHTML = `
        <div id="hato-animal-list" class="animal-list">
          ${slice.map(buildAnimalCardHTML).join('')}
        </div>
        ${remaining > 0 ? `
          <div id="hato-load-more-sentinel" class="load-more-wrap">
            <button type="button" id="btn-hato-load-more" class="btn btn--secondary btn--full">
              Cargar más animales (quedan ${remaining})
            </button>
          </div>
        ` : ''}
      `;
    }

    return { countText, hasFilters, activeFiltersCount, cardsHTML, totalInactive };
  }

  function appendNextListPage() {
    const animalListEl = document.getElementById('hato-animal-list');
    if (!animalListEl) {
      updateListResultsInPlace();
      return;
    }

    const totalMatched = currentFilteredAnimals.length;
    if (renderedListCount >= totalMatched) {
      disconnectListObserver();
      const sentinel = document.getElementById('hato-load-more-sentinel');
      if (sentinel && sentinel.parentNode) sentinel.parentNode.removeChild(sentinel);
      return;
    }

    const nextSlice = currentFilteredAnimals.slice(renderedListCount, renderedListCount + LIST_PAGE_SIZE);
    if (nextSlice.length === 0) return;

    const template = document.createElement('template');
    template.innerHTML = nextSlice.map(buildAnimalCardHTML).join('');
    animalListEl.appendChild(template.content);

    renderedListCount += nextSlice.length;
    state.visibleLimit = Math.max(state.visibleLimit, renderedListCount);
    const remaining = Math.max(0, totalMatched - renderedListCount);
    const sentinel = document.getElementById('hato-load-more-sentinel');

    if (remaining > 0) {
      const loadMoreBtn = document.getElementById('btn-hato-load-more');
      if (loadMoreBtn) {
        loadMoreBtn.textContent = `Cargar más animales (quedan ${remaining})`;
      }
      if (listObserver && sentinel) {
        listObserver.unobserve(sentinel);
        listObserver.observe(sentinel);
      }
    } else {
      disconnectListObserver();
      if (sentinel && sentinel.parentNode) sentinel.parentNode.removeChild(sentinel);
    }
  }

  function updateActiveFiltersBarDOM() {
    const bar = document.getElementById('hato-active-filters-bar');
    if (!bar) return;
    const html = renderActiveFiltersBarHTML();
    bar.innerHTML = html;
    bar.hidden = !html;
  }

  function updateListResultsInPlace() {
    const countEl = document.getElementById('hato-count-text');
    const clearBtn = document.getElementById('btn-clear-hato-filters');
    const toggleBtn = document.getElementById('btn-toggle-hato-filters');
    const toggleLabel = document.getElementById('hato-filters-btn-label');
    const inactiveLabel = document.getElementById('label-show-inactive');
    const listWrap = document.getElementById('hato-cards-list');
    if (!countEl || !listWrap) return;

    const { countText, hasFilters, activeFiltersCount, cardsHTML, totalInactive } = renderListaResultsInner();
    countEl.innerHTML = countText;
    if (clearBtn) clearBtn.hidden = !hasFilters;
    if (toggleBtn) toggleBtn.classList.toggle('tiene-activos', activeFiltersCount > 0);
    if (toggleLabel) toggleLabel.textContent = activeFiltersCount > 0 ? `Filtros (${activeFiltersCount})` : 'Filtros';
    if (inactiveLabel) inactiveLabel.textContent = `Mostrar también inactivos (${totalInactive})`;
    updateActiveFiltersBarDOM();
    listWrap.innerHTML = cardsHTML;
    setupListSentinelObserver();
  }

  function disconnectListObserver() {
    if (listObserver) {
      listObserver.disconnect();
      listObserver = null;
    }
  }

  function setupListSentinelObserver() {
    disconnectListObserver();
    const sentinel = document.getElementById('hato-load-more-sentinel');
    if (!sentinel || typeof IntersectionObserver !== 'function') return;

    listObserver = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        appendNextListPage();
      }
    }, { rootMargin: '220px 0px' });

    listObserver.observe(sentinel);
  }

  function renderListaView() {
    const effectiveLotes = getEffectiveLotes();
    const { sinLote } = getActiveCountsByLote();
    const { countText, hasFilters, activeFiltersCount, cardsHTML, totalInactive } = renderListaResultsInner();
    const hasOtrasCategorias = state.animals.some((a) => !isStandardCategory(a.categoria));
    const activeFiltersBarHTML = renderActiveFiltersBarHTML();

    const categoryOptionItems = [
      { value: 'Todas', label: 'Todas las categorías' },
      ...ALL_CATEGORIES.map((cat) => ({ value: cat, label: cat }))
    ];
    if (hasOtrasCategorias || state.filterCategoria === OTRAS_CATEGORIAS_FILTER_TOKEN) {
      categoryOptionItems.push({ value: OTRAS_CATEGORIAS_FILTER_TOKEN, label: 'Otras categorías' });
    }
    const categoryOptions = categoryOptionItems.map((item) => (
      `<option value="${esc(item.value)}"${state.filterCategoria === item.value ? ' selected' : ''}>${esc(item.label)}</option>`
    )).join('');

    const loteOptionsArr = [
      { value: 'Todos', label: 'Todos los lotes' },
      ...effectiveLotes.map((name) => ({ value: name, label: name }))
    ];
    if (sinLote > 0 || state.filterLote === SIN_LOTE_FILTER_TOKEN) {
      loteOptionsArr.push({ value: SIN_LOTE_FILTER_TOKEN, label: 'Sin lote asignado' });
    }
    const loteOptions = loteOptionsArr.map((item) => (
      `<option value="${esc(item.value)}"${state.filterLote === item.value ? ' selected' : ''}>${esc(item.label)}</option>`
    )).join('');

    const filtrosBtnLabel = activeFiltersCount > 0 ? `Filtros (${activeFiltersCount})` : 'Filtros';

    return `
      <header class="view-header hato-header-row--compact">
        <div class="hato-header-row__title-wrap">
          <h1 class="view-header__title">Lista y buscador</h1>
        </div>
        <button type="button" id="btn-top-nuevo-animal" class="btn btn--primary btn--sm" data-action="goto-new-animal">
          <span>+ Nuevo animal</span>
        </button>
      </header>

      <div class="search-box search-box--compact">
        <svg class="search-box__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="11" cy="11" r="8"/>
          <line x1="21" y1="21" x2="16.65" y2="16.65"/>
        </svg>
        <input
          type="search"
          id="input-hato-search"
          class="form-input search-box__input"
          placeholder="Buscar chapeta, nombre o lote…"
          autocomplete="off"
          value="${esc(state.searchQuery)}"
          aria-label="Buscar animales"
        >
        <button type="button" id="btn-clear-search" class="search-box__clear" aria-label="Limpiar búsqueda" ${state.searchQuery ? '' : 'hidden'}>✕</button>
      </div>

      <div class="barra-herramientas">
        <div id="hato-count-text" class="barra-herramientas__conteo">${countText}</div>
        <button
          type="button"
          id="btn-toggle-hato-filters"
          class="btn-desplegable${activeFiltersCount > 0 ? ' tiene-activos' : ''}"
          aria-expanded="${state.filtersPanelOpen ? 'true' : 'false'}"
          aria-controls="hato-filters-panel"
        >
          <span id="hato-filters-btn-label">${esc(filtrosBtnLabel)}</span>
          <span class="btn-desplegable__flecha" aria-hidden="true">▼</span>
        </button>
      </div>

      <div id="hato-active-filters-bar" role="region" aria-label="Filtros activos" style="margin-bottom: 10px;"${activeFiltersBarHTML ? '' : ' hidden'}>${activeFiltersBarHTML}</div>

      <section id="hato-filters-panel" class="panel-desplegable" aria-label="Filtros del hato"${state.filtersPanelOpen ? '' : ' hidden'}>
        <div class="panel-desplegable__header">
          <h2 class="panel-desplegable__titulo">Filtros del hato</h2>
          <button type="button" id="btn-clear-hato-filters" class="btn-link panel-desplegable__limpiar" data-action="clear-list-filters"${hasFilters ? '' : ' hidden'}>Limpiar</button>
        </div>

        <div class="panel-desplegable__grid">
          <div class="panel-desplegable__campo">
            <label class="panel-desplegable__label" for="select-filter-cat">Categoría</label>
            <select id="select-filter-cat" class="form-input form-select panel-desplegable__select">
              ${categoryOptions}
            </select>
          </div>

          <div class="panel-desplegable__campo">
            <label class="panel-desplegable__label" for="select-filter-lote">Lote</label>
            <select id="select-filter-lote" class="form-input form-select panel-desplegable__select">
              ${loteOptions}
            </select>
          </div>
        </div>

        <div class="panel-desplegable__footer">
          <label class="switch-compacto" for="toggle-show-inactive">
            <input type="checkbox" id="toggle-show-inactive" class="switch-compacto__input"${state.showInactive ? ' checked' : ''}>
            <span class="switch-compacto__track" aria-hidden="true"></span>
            <span id="label-show-inactive" class="switch-compacto__texto">Mostrar también inactivos (${totalInactive})</span>
          </label>
        </div>
      </section>

      <div id="hato-cards-list">${cardsHTML}</div>
    `;
  }

  /* ========================================================================
     Vista 2 — Registro y Edición de Animal (hato-nuevo)
     ======================================================================== */

  function renderPhotoSlotHTML(slotNum) {
    const slot = state.pendingPhotoSlots[slotNum];
    const compressing = state.slotCompressing[slotNum];
    const previewUrl = getSlotPreviewUrl(slot);
    const hasPhoto = slot && slot.status !== 'removed' && previewUrl;
    const label = slotNum === 1 ? 'Foto 1 · Principal' : `Foto ${slotNum}`;

    if (compressing) {
      return `
        <div class="photo-slot photo-slot--busy" data-slot-container="${slotNum}">
          <div class="photo-slot__title">${esc(label)}</div>
          <div class="photo-slot__placeholder">
            <strong>Comprimiendo…</strong>
            <span>Optimizando a máx. 800px</span>
          </div>
        </div>
      `;
    }

    if (hasPhoto) {
      const sizeStr = slot.size_bytes ? FOTOS.formatBytesKB(slot.size_bytes) : '';
      const fmtStr = slot.mime ? FOTOS.getPhotoFormatLabel(slot.mime) : '';
      const dims = (slot.width && slot.height) ? `${slot.width}×${slot.height}` : '';
      const metaLine = [sizeStr, fmtStr, dims].filter(Boolean).join(' · ');

      return `
        <div class="photo-slot photo-slot--filled" data-slot-container="${slotNum}">
          <div class="photo-slot__title">${esc(label)}</div>
          <button type="button" class="photo-slot__preview-btn" data-preview-slot="${slotNum}" aria-label="Ampliar ${esc(label)}">
            <img src="${esc(previewUrl)}" alt="${esc(label)}">
          </button>
          ${metaLine ? `<div class="photo-slot__meta">${esc(metaLine)}</div>` : ''}
          <div class="photo-slot__actions">
            <label class="btn btn--secondary btn--sm photo-slot__btn" for="input-foto-slot-${slotNum}">Reemplazar</label>
            <button type="button" class="btn btn--danger btn--sm photo-slot__btn" data-remove-slot="${slotNum}">Quitar</button>
          </div>
          <input type="file" id="input-foto-slot-${slotNum}" class="sr-only" accept="image/*" data-photo-slot="${slotNum}">
        </div>
      `;
    }

    return `
      <div class="photo-slot" data-slot-container="${slotNum}">
        <div class="photo-slot__title">${esc(label)}</div>
        <label class="photo-slot__drop" for="input-foto-slot-${slotNum}">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/>
            <circle cx="12" cy="13" r="4"/>
          </svg>
          <span>Tomar o elegir foto</span>
        </label>
        <input type="file" id="input-foto-slot-${slotNum}" class="sr-only" accept="image/*" data-photo-slot="${slotNum}">
      </div>
    `;
  }

  function updatePhotoSlotDOM(slotNum) {
    const grid = document.getElementById('photo-slots-grid');
    if (!grid) return false;
    const target = grid.querySelector(`[data-slot-container="${slotNum}"]`);
    if (!target) return false;

    const template = document.createElement('template');
    template.innerHTML = renderPhotoSlotHTML(slotNum).trim();
    const nextNode = template.content.firstElementChild;
    if (!nextNode) return false;

    target.replaceWith(nextNode);
    return true;
  }

  function renderNuevoView() {
    if (!state.formDraft) {
      prepareCreateMode();
    }
    const d = state.formDraft;
    const isEditing = Boolean(state.editingAnimalId);
    const categories = CATEGORIES_BY_SEX[d.sexo] || CATEGORIES_BY_SEX.Hembra;
    const todayISO = getTodayLocalISO();
    const agePreview = calculateApproxAge(d.fecha_nacimiento, false);

    // Opciones de lotes (incluye lote actual del animal si no estuviera en config)
    const loteOptions = Array.from(state.lotes);
    if (d.lote && !loteOptions.includes(d.lote)) {
      loteOptions.push(d.lote);
    }

    // Opciones de madre/padre (hembras y machos registrados excluyendo este animal)
    const femaleOptions = state.animals.filter((a) => a.sexo === 'Hembra' && a.id !== state.editingAnimalId);
    const maleOptions = state.animals.filter((a) => a.sexo === 'Macho' && a.id !== state.editingAnimalId);

    const dup = state.duplicateWarningAnimal || findActiveDuplicateByChapeta(d.chapeta, state.editingAnimalId);
    const dupConfirmed = Boolean(dup && DB.normalizeChapeta(state.duplicateConfirmedChapeta) === DB.normalizeChapeta(d.chapeta));

    return `
      <header class="view-header hato-header-row">
        <div>
          <span class="view-header__kicker">Hato (Inventario)</span>
          <h1 class="view-header__title">${isEditing ? `Editar animal #${esc(d.chapeta)}` : 'Nuevo animal'}</h1>
          <p class="view-header__desc">
            ${isEditing
              ? 'Actualice los datos o fotos del animal. Conserva su chapeta e historial.'
              : 'Registro rápido para corral. Las fotos se optimizan y guardan en el teléfono.'}
          </p>
        </div>
        ${isEditing ? `
          <button type="button" class="btn btn--secondary" data-action="cancel-edit">Cancelar</button>
        ` : ''}
      </header>

      <form id="form-animal" class="field-card field-card--highlight" novalidate>
        ${state.formError ? `<div class="status-banner status-banner--error" role="alert">${esc(state.formError)}</div>` : ''}

        <div class="form-grid form-grid--two">
          <div class="form-field">
            <label class="form-label" for="input-animal-chapeta">Chapeta / Número *</label>
            <input
              type="text"
              id="input-animal-chapeta"
              name="chapeta"
              class="form-input form-input--xl"
              maxlength="40"
              required
              autocomplete="off"
              placeholder="Ej. 1042 o A-15"
              value="${esc(d.chapeta)}"
            >
            <div id="chapeta-dup-warning">
              ${dup ? `
                <div class="warning-box" role="alert">
                  <strong>Aviso: chapeta ya registrada en activos</strong>
                  <div>
                    Ya existe el animal activo <strong>#${esc(dup.chapeta)}</strong>${dup.nombre ? ` (${esc(dup.nombre)})` : ''}${dup.lote ? ` · Lote: ${esc(dup.lote)}` : ''}.
                    ${dupConfirmed
                      ? '<span class="warning-box__confirmed">Confirmado: puede guardar con esta chapeta.</span>'
                      : 'Verifique si es un error o confirme que desea continuar.'}
                  </div>
                </div>
              ` : ''}
            </div>
          </div>

          <div class="form-field">
            <label class="form-label" for="input-animal-nombre">Nombre (opcional)</label>
            <input
              type="text"
              id="input-animal-nombre"
              name="nombre"
              class="form-input"
              maxlength="70"
              autocomplete="off"
              placeholder="Ej. Lucera, Morena…"
              value="${esc(d.nombre)}"
            >
          </div>
        </div>

        <div class="form-field" style="margin-top: 14px;">
          <span class="form-label">Sexo *</span>
          <div class="segmented-group segmented-group--2" role="group" aria-label="Sexo del animal">
            <button type="button" class="segmented-btn${d.sexo === 'Hembra' ? ' is-active' : ''}" data-select-sex="Hembra" aria-pressed="${d.sexo === 'Hembra' ? 'true' : 'false'}">Hembra</button>
            <button type="button" class="segmented-btn${d.sexo === 'Macho' ? ' is-active' : ''}" data-select-sex="Macho" aria-pressed="${d.sexo === 'Macho' ? 'true' : 'false'}">Macho</button>
          </div>
        </div>

        <div class="form-field" style="margin-top: 14px;">
          <span class="form-label">Categoría *</span>
          <div id="group-animal-categoria" class="segmented-group segmented-group--3" role="group" aria-label="Categoría del animal">
            ${categories.map((cat) => {
              const active = d.categoria === cat;
              return `<button type="button" class="segmented-btn${active ? ' is-active' : ''}" data-select-cat="${esc(cat)}" aria-pressed="${active ? 'true' : 'false'}">${esc(cat)}</button>`;
            }).join('')}
          </div>
        </div>

        <div class="form-grid form-grid--two" style="margin-top: 14px;">
          <div class="form-field">
            <label class="form-label" for="select-animal-raza">Raza / Cruce</label>
            <select id="select-animal-raza" class="form-input form-select">
              ${BREED_OPTIONS.map((b) => `<option value="${esc(b)}"${d.razaPreset === b ? ' selected' : ''}>${esc(b)}</option>`).join('')}
              <option value="Otra"${d.razaPreset === 'Otra' ? ' selected' : ''}>Otra (escribir)</option>
            </select>
          </div>

          <div class="form-field" id="wrap-raza-otra" ${d.razaPreset === 'Otra' ? '' : 'hidden'}>
            <label class="form-label" for="input-animal-raza-otra">Especifique la raza / cruce</label>
            <input
              type="text"
              id="input-animal-raza-otra"
              class="form-input"
              maxlength="80"
              placeholder="Ej. Gyr x Holstein, Bon…"
              value="${esc(d.razaCustom)}"
            >
          </div>
        </div>

        <div class="form-grid form-grid--two" style="margin-top: 14px;">
          <div class="form-field">
            <label class="form-label" for="input-animal-nacimiento">Fecha de nacimiento (opcional)</label>
            <input
              type="date"
              id="input-animal-nacimiento"
              class="form-input"
              max="${esc(todayISO)}"
              value="${esc(d.fecha_nacimiento)}"
            >
            <p id="animal-age-preview" class="form-hint">
              ${agePreview ? `Edad aproximada: <strong>${esc(agePreview)}</strong>` : 'Si la ingresa, se calcula automáticamente la edad en meses o años.'}
            </p>
          </div>

          <div class="form-field">
            <label class="form-label" for="input-animal-hierro">Hierro / Marca (opcional)</label>
            <input
              type="text"
              id="input-animal-hierro"
              class="form-input"
              maxlength="40"
              placeholder="Ej. HLE, JM, 7A…"
              value="${esc(d.hierro)}"
            >
            <p class="form-hint">Se recuerda el último hierro usado para agilizar el siguiente registro.</p>
          </div>
        </div>

        <div class="form-grid form-grid--two" style="margin-top: 14px;">
          <div class="form-field">
            <label class="form-label" for="select-animal-lote">Lote / Grupo</label>
            <select id="select-animal-lote" class="form-input form-select">
              <option value=""${!d.lote ? ' selected' : ''}>Sin lote asignado</option>
              ${loteOptions.map((l) => `<option value="${esc(l)}"${d.lote === l ? ' selected' : ''}>${esc(l)}</option>`).join('')}
            </select>
          </div>

          <div class="form-field">
            <span class="form-label">Estado</span>
            <div class="readonly-field">
              <span class="${getEstadoBadgeClass(d.estado)}">${esc(d.estado)}</span>
              <span class="form-hint">${isEditing ? 'Para dar de baja o reactivar use la ficha o Bajas/Ventas.' : 'Todo animal nuevo inicia como Activo.'}</span>
            </div>
          </div>
        </div>

        <div class="form-grid form-grid--two" style="margin-top: 14px;">
          <div class="form-field">
            <label class="form-label" for="select-animal-madre">Madre (opcional)</label>
            <select id="select-animal-madre" class="form-input form-select">
              <option value="">Elegir de hembras registradas…</option>
              ${femaleOptions.map((m) => {
                const label = `#${m.chapeta}${m.nombre ? ` — ${m.nombre}` : ''}${m.estado !== 'Activo' ? ` (${m.estado})` : ''}`;
                return `<option value="${esc(m.id)}"${d.madre_id === m.id ? ' selected' : ''}>${esc(label)}</option>`;
              }).join('')}
            </select>
            <input
              type="text"
              id="input-animal-madre-libre"
              class="form-input"
              maxlength="80"
              placeholder="O escriba chapeta / nombre libre"
              value="${esc(d.madre)}"
            >
          </div>

          <div class="form-field">
            <label class="form-label" for="select-animal-padre">Padre (opcional)</label>
            <select id="select-animal-padre" class="form-input form-select">
              <option value="">Elegir de machos registrados…</option>
              ${maleOptions.map((p) => {
                const label = `#${p.chapeta}${p.nombre ? ` — ${p.nombre}` : ''}${p.estado !== 'Activo' ? ` (${p.estado})` : ''}`;
                return `<option value="${esc(p.id)}"${d.padre_id === p.id ? ' selected' : ''}>${esc(label)}</option>`;
              }).join('')}
            </select>
            <input
              type="text"
              id="input-animal-padre-libre"
              class="form-input"
              maxlength="80"
              placeholder="O escriba toro / pajilla libre"
              value="${esc(d.padre)}"
            >
          </div>
        </div>

        <div class="form-field" style="margin-top: 14px;">
          <label class="form-label" for="input-animal-observaciones">Observaciones</label>
          <textarea
            id="input-animal-observaciones"
            class="form-input form-textarea"
            rows="3"
            maxlength="600"
            placeholder="Color de pelaje, señas particulares, cicatrices, procedencia…"
          >${esc(d.observaciones)}</textarea>
        </div>

        <div class="form-field" style="margin-top: 18px;">
          <span class="form-label">Fotografías del animal (máximo 3)</span>
          <p class="form-hint">Se guardan comprimidas en este teléfono (no viajan dentro del respaldo <code>.json</code>).</p>
          <div class="photo-slots-grid" id="photo-slots-grid">
            ${[1, 2, 3].map(renderPhotoSlotHTML).join('')}
          </div>
        </div>

        ${dup && !dupConfirmed ? `
          <div id="dup-confirm-box" class="warning-box warning-box--action" hidden>
            <strong>¿Desea guardar de todas formas con la chapeta "#${esc(d.chapeta)}" repetida?</strong>
            <div class="btn-row" style="margin-top: 10px;">
              <button type="button" id="btn-confirm-dup-save" class="btn btn--earth"${state.isSavingAnimal ? ' disabled' : ''}>Sí, guardar con chapeta repetida</button>
              <button type="button" id="btn-cancel-dup-save" class="btn btn--secondary">Revisar chapeta</button>
            </div>
          </div>
        ` : ''}

        <div class="btn-row" style="margin-top: 18px;">
          <button type="submit" id="btn-guardar-animal" class="btn btn--primary btn--full"${state.isSavingAnimal ? ' disabled' : ''}>
            <span>${state.isSavingAnimal ? 'Guardando…' : (isEditing ? 'Guardar cambios de la ficha' : 'Guardar animal')}</span>
          </button>
        </div>
      </form>
    `;
  }

  /* ========================================================================
     Vista 3 — Ficha Detallada del Animal (hato-ficha)
     ======================================================================== */

  function renderBajaFormHTML(animalId, formIdPrefix = 'ficha', showAnimalSelect = false) {
    const todayISO = getTodayLocalISO();
    const activeAnimals = showAnimalSelect
      ? state.animals.filter((a) => a.estado === 'Activo')
      : [];

    return `
      <form id="${esc(formIdPrefix)}-baja-form" class="inline-panel" novalidate>
        <h3 class="inline-panel__title">Registrar baja / venta (sin borrado físico)</h3>
        <p class="form-hint">El animal conserva su historial completo en IndexedDB y sigue trazable en respaldos y fusiones <code>.json</code>.</p>

        ${showAnimalSelect ? `
          <div class="form-field" style="margin-top: 10px;">
            <label class="form-label" for="${esc(formIdPrefix)}-baja-animal">Animal activo *</label>
            <select id="${esc(formIdPrefix)}-baja-animal" class="form-input form-select" required>
              <option value="">Seleccione un animal activo…</option>
              ${activeAnimals.map((a) => (
                `<option value="${esc(a.id)}">#${esc(a.chapeta)}${a.nombre ? ` — ${esc(a.nombre)}` : ''} · ${esc(a.categoria)}${a.lote ? ` · ${esc(a.lote)}` : ''}</option>`
              )).join('')}
            </select>
          </div>
        ` : `<input type="hidden" id="${esc(formIdPrefix)}-baja-animal" value="${esc(animalId || '')}">`}

        <div class="form-field" style="margin-top: 12px;">
          <span class="form-label">Tipo de salida *</span>
          <div class="segmented-group segmented-group--3" role="group" aria-label="Tipo de baja">
            ${BAJA_TYPES.map((t, idx) => `
              <label class="segmented-radio">
                <input type="radio" name="${esc(formIdPrefix)}_tipo_baja" value="${esc(t)}"${idx === 0 ? ' checked' : ''}>
                <span>${esc(t)}</span>
              </label>
            `).join('')}
          </div>
        </div>

        <div class="form-grid form-grid--two" style="margin-top: 12px;">
          <div class="form-field">
            <label class="form-label" for="${esc(formIdPrefix)}-fecha-baja">Fecha de baja *</label>
            <input type="date" id="${esc(formIdPrefix)}-fecha-baja" class="form-input" max="${esc(todayISO)}" value="${esc(todayISO)}" required>
          </div>
          <div class="form-field">
            <label class="form-label" for="${esc(formIdPrefix)}-valor-venta">Valor de venta (opcional, COP)</label>
            <input type="number" id="${esc(formIdPrefix)}-valor-venta" class="form-input" inputmode="numeric" min="0" step="1000" placeholder="Ej. 3500000">
          </div>
        </div>

        <div class="form-field" style="margin-top: 12px;">
          <label class="form-label" for="${esc(formIdPrefix)}-motivo-baja">Motivo / comprador / detalle</label>
          <input type="text" id="${esc(formIdPrefix)}-motivo-baja" class="form-input" maxlength="200" placeholder="Ej. Venta en subasta, accidente, edad avanzada…">
        </div>

        <div class="btn-row">
          <button type="submit" class="btn btn--danger">Confirmar baja</button>
          <button type="button" class="btn btn--secondary" data-action="close-baja-panel">Cancelar</button>
        </div>
      </form>
    `;
  }

  const FICHA_TABS = Object.freeze([
    { id: 'identidad', label: 'Identidad y Lote' },
    { id: 'ciclo', label: 'Ciclo e IA' },
    { id: 'peso', label: 'Peso y GDP' },
    { id: 'sanidad', label: 'Sanidad y Manejo' }
  ]);

  function getValidFichaTab(tabId) {
    return FICHA_TABS.some((t) => t.id === tabId) ? tabId : 'identidad';
  }

  function renderFichaTabIconSVG(tabId) {
    if (tabId === 'ciclo') return buildCycleIconSVG('ficha-tab__icon');
    if (tabId === 'peso') return buildWeightIconSVG('ficha-tab__icon');
    if (tabId === 'sanidad') return buildHealthIconSVG('ficha-tab__icon');
    return buildTagIconSVG('ficha-tab__icon');
  }

  function renderFichaTabPanelHTML(animal, loadedPhotos) {
    const activeTab = getValidFichaTab(state.fichaTab);

    if (activeTab === 'ciclo') {
      if (global.CG_REPRODUCCION && typeof global.CG_REPRODUCCION.renderAnimalCicloHTML === 'function') {
        return global.CG_REPRODUCCION.renderAnimalCicloHTML(animal);
      }
      return `
        <div class="field-card ficha-empty-tab">
          <div class="ficha-empty-tab__icon" aria-hidden="true">${buildCycleIconSVG('')}</div>
          <h2 class="ficha-empty-tab__title">Sin eventos reproductivos registrados</h2>
          <p class="ficha-empty-tab__desc">Aquí aparecerán los celos (regla AM/PM), protocolos IATF, servicios, palpaciones y partos de <strong>#${esc(animal.chapeta)}</strong>.</p>
        </div>
      `;
    }

    if (activeTab === 'peso') {
      if (global.CG_PESAJES && typeof global.CG_PESAJES.renderAnimalPesoHTML === 'function') {
        return global.CG_PESAJES.renderAnimalPesoHTML(animal);
      }
      return `
        <div class="field-card ficha-empty-tab">
          <div class="ficha-empty-tab__icon" aria-hidden="true">${buildWeightIconSVG('')}</div>
          <h2 class="ficha-empty-tab__title">Sin pesajes registrados</h2>
          <p class="ficha-empty-tab__desc">Aquí aparecerá el historial de báscula y la ganancia diaria de peso (GDP) de <strong>#${esc(animal.chapeta)}</strong>.</p>
        </div>
      `;
    }

    if (activeTab === 'sanidad') {
      if (global.CG_SANIDAD && typeof global.CG_SANIDAD.renderAnimalSanidadHTML === 'function') {
        return global.CG_SANIDAD.renderAnimalSanidadHTML(animal);
      }
      return `
        <div class="field-card ficha-empty-tab">
          <div class="ficha-empty-tab__icon" aria-hidden="true">${buildHealthIconSVG('')}</div>
          <h2 class="ficha-empty-tab__title">Sin eventos sanitarios registrados</h2>
          <p class="ficha-empty-tab__desc">Aquí aparecerán las vacunas, purgas, tratamientos y días de retiro de <strong>#${esc(animal.chapeta)}</strong>.</p>
        </div>
      `;
    }

    const ageLong = calculateApproxAge(animal.fecha_nacimiento, false);
    const isInactive = animal.estado !== 'Activo';
    const offspring = state.animals.filter((c) => c.madre_id === animal.id || c.padre_id === animal.id);
    const madreLinked = animal.madre_id ? state.animalsById.get(animal.madre_id) : null;
    const padreLinked = animal.padre_id ? state.animalsById.get(animal.padre_id) : null;
    const effectiveLotes = Array.from(state.lotes);
    if (animal.lote && !effectiveLotes.includes(animal.lote)) effectiveLotes.push(animal.lote);
    const photos = Array.isArray(loadedPhotos) ? loadedPhotos : [];

    const photosSectionHTML = photos.length > 0 ? `
      <div class="ficha-subsection">
        <div class="ficha-subsection__head">
          <h3 class="ficha-subsection__title">Fotografías (${photos.length}/3)</h3>
          <button type="button" class="btn-link" data-action="edit-ficha">Gestionar</button>
        </div>
        <div class="ficha-gallery ficha-gallery--count-${Math.min(3, photos.length)}">
          ${photos.map((p, idx) => {
            const url = FOTOS.getOrCreateUrl(p, PHOTO_SCOPE_FICHA);
            return `
              <button type="button" class="ficha-gallery__item" data-open-lightbox="${idx}" aria-label="Ampliar foto ${idx + 1} de chapeta ${esc(animal.chapeta)}">
                <img src="${esc(url)}" alt="Foto ${idx + 1} de #${esc(animal.chapeta)}" decoding="async">
                <span class="ficha-gallery__tag">Foto ${p.orden || (idx + 1)}</span>
              </button>
            `;
          }).join('')}
        </div>
      </div>
    ` : `
      <div class="ficha-subsection">
        <div class="ficha-subsection__head">
          <h3 class="ficha-subsection__title">Fotografías (0/3)</h3>
        </div>
        <div class="ficha-no-photos-row">
          <span class="form-hint">Sin fotos guardadas aún para este animal.</span>
          <button type="button" class="btn btn--secondary btn--sm" data-action="edit-ficha">+ Agregar fotos</button>
        </div>
      </div>
    `;

    return `
      <div class="field-card ficha-detail-panel">
        <div class="ficha-detail-head">
          <h2 class="field-card__title">Identidad y Lote</h2>
          <button type="button" class="btn btn--secondary btn--sm" data-action="toggle-lote-panel">Cambiar lote</button>
        </div>

        ${state.fichaInlinePanel === 'cambiar-lote' ? `
          <form id="ficha-lote-form" class="inline-panel" style="margin-bottom: 12px;">
            <label class="form-label" for="ficha-select-lote">Nuevo lote para #${esc(animal.chapeta)}</label>
            <select id="ficha-select-lote" class="form-input form-select">
              <option value=""${!animal.lote ? ' selected' : ''}>Sin lote asignado</option>
              ${effectiveLotes.map((l) => `<option value="${esc(l)}"${animal.lote === l ? ' selected' : ''}>${esc(l)}</option>`).join('')}
            </select>
            <div class="btn-row">
              <button type="submit" class="btn btn--primary btn--sm">Guardar lote</button>
              <button type="button" class="btn btn--secondary btn--sm" data-action="close-inline-panel">Cancelar</button>
            </div>
          </form>
        ` : ''}

        <ul class="spec-list">
          <li class="spec-list__item"><span class="spec-list__key">Chapeta</span><span class="spec-list__val spec-list__val--strong">#${esc(animal.chapeta)}</span></li>
          <li class="spec-list__item"><span class="spec-list__key">Nombre</span><span class="spec-list__val">${esc(animal.nombre || '—')}</span></li>
          <li class="spec-list__item"><span class="spec-list__key">Sexo</span><span class="spec-list__val">${esc(animal.sexo || '—')}</span></li>
          <li class="spec-list__item"><span class="spec-list__key">Categoría</span><span class="spec-list__val">${esc(animal.categoria || '—')}</span></li>
          <li class="spec-list__item"><span class="spec-list__key">Raza / Cruce</span><span class="spec-list__val">${esc(animal.raza || '—')}</span></li>
          <li class="spec-list__item"><span class="spec-list__key">Nacimiento</span><span class="spec-list__val">${animal.fecha_nacimiento ? `${esc(formatDateDisplay(animal.fecha_nacimiento))}${ageLong ? ` (${esc(ageLong)})` : ''}` : 'Sin registrar'}</span></li>
          <li class="spec-list__item"><span class="spec-list__key">Hierro / Marca</span><span class="spec-list__val">${esc(animal.hierro || '—')}</span></li>
          <li class="spec-list__item">
            <span class="spec-list__key">Lote actual</span>
            <span class="spec-list__val">
              ${animal.lote
                ? `<button type="button" class="btn-link" data-goto-lote="${esc(animal.lote)}">${esc(animal.lote)} →</button>`
                : 'Sin lote asignado'}
            </span>
          </li>
          ${animal.observaciones ? `<li class="spec-list__item"><span class="spec-list__key">Observaciones</span><span class="spec-list__val spec-list__val--prose">${esc(animal.observaciones)}</span></li>` : ''}
        </ul>

        <div class="ficha-subsection">
          <h3 class="ficha-subsection__title">Origen y genealogía</h3>
          <ul class="spec-list">
            <li class="spec-list__item">
              <span class="spec-list__key">Madre</span>
              <span class="spec-list__val">
                ${madreLinked
                  ? `<button type="button" class="btn-link" data-open-ficha="${esc(madreLinked.id)}">#${esc(madreLinked.chapeta)}${madreLinked.nombre ? ` (${esc(madreLinked.nombre)})` : ''} →</button>`
                  : esc(animal.madre || 'Sin registrar')}
              </span>
            </li>
            <li class="spec-list__item">
              <span class="spec-list__key">Padre</span>
              <span class="spec-list__val">
                ${padreLinked
                  ? `<button type="button" class="btn-link" data-open-ficha="${esc(padreLinked.id)}">#${esc(padreLinked.chapeta)}${padreLinked.nombre ? ` (${esc(padreLinked.nombre)})` : ''} →</button>`
                  : esc(animal.padre || 'Sin registrar')}
              </span>
            </li>
            <li class="spec-list__item">
              <span class="spec-list__key">Crías (${offspring.length})</span>
              <span class="spec-list__val">
                ${offspring.length > 0
                  ? offspring.map((c) => `<button type="button" class="chip-link" data-open-ficha="${esc(c.id)}">#${esc(c.chapeta)}${c.nombre ? ` ${esc(c.nombre)}` : ''}</button>`).join(' ')
                  : 'Ninguna cría vinculada aún'}
              </span>
            </li>
          </ul>
        </div>

        ${photosSectionHTML}

        <p class="form-hint" style="margin-top: 14px;">
          Alta: ${esc(host.formatDateTimeLocal(animal.created_at))} · Último cambio: ${esc(host.formatDateTimeLocal(animal.updated_at))}
        </p>

        <div class="ficha-salida-section">
          <div class="ficha-salida-section__head">
            <div>
              <h3 class="ficha-salida-section__title">Control de salida</h3>
              <p class="form-hint">${isInactive ? 'El animal conserva su historial completo en este teléfono.' : 'Conserva el historial completo sin borrado físico.'}</p>
            </div>
            ${isInactive
              ? `<button type="button" class="btn btn--earth btn--sm" data-action="reactivate-ficha">Reactivar animal</button>`
              : `<button type="button" class="btn btn--sm btn-salida-discreta" data-action="toggle-baja-panel">Registrar baja / venta</button>`}
          </div>

          ${state.fichaInlinePanel === 'baja' && !isInactive ? renderBajaFormHTML(animal.id, 'ficha', false) : ''}
        </div>
      </div>
    `;
  }

  function renderFichaView() {
    const animal = state.selectedAnimalId ? state.animalsById.get(state.selectedAnimalId) : null;
    if (!animal) {
      return `
        <div class="field-card empty-state" style="margin-top: 14px;">
          <h1 class="empty-state__title">Animal no encontrado</h1>
          <p class="empty-state__desc">El registro solicitado no está disponible en la base local.</p>
          <div class="btn-row" style="justify-content:center;">
            <button type="button" class="btn btn--primary" data-action="back-from-ficha">← Volver a la lista</button>
          </div>
        </div>
      `;
    }

    const isInactive = animal.estado !== 'Activo';
    const loadedPhotos = state.fichaPhotosAnimalId === animal.id ? state.fichaPhotos : [];
    const primaryFallback = state.primaryPhotoByAnimalId.get(animal.id) || null;
    const heroPhoto = loadedPhotos.length > 0 ? loadedPhotos[0] : primaryFallback;
    const heroPhotoUrl = heroPhoto ? FOTOS.getOrCreateUrl(heroPhoto, PHOTO_SCOPE_FICHA) : '';
    const photoCount = loadedPhotos.length > 0 ? loadedPhotos.length : (primaryFallback ? 1 : 0);

    const ageCompact = calculateApproxAge(animal.fecha_nacimiento, true);
    const metaLabel = [animal.sexo || 'Hembra', animal.raza || '', ageCompact || '']
      .filter(Boolean)
      .join(' · ');

    const loteValue = animal.lote ? animal.lote : 'Sin lote';
    const lastRecordLabel = formatShortDateFromISO(animal.updated_at || animal.created_at);
    const activeTab = getValidFichaTab(state.fichaTab);

    const tabsHTML = FICHA_TABS.map((tab) => {
      const isActive = tab.id === activeTab;
      return `
        <button
          type="button"
          class="ficha-tab${isActive ? ' is-active' : ''}"
          role="tab"
          aria-selected="${isActive ? 'true' : 'false'}"
          aria-controls="ficha-tab-panel"
          data-ficha-tab="${esc(tab.id)}"
        >
          ${renderFichaTabIconSVG(tab.id)}
          <span>${esc(tab.label)}</span>
        </button>
      `;
    }).join('');

    return `
      <article class="field-card ficha-hero-card">
        <div class="ficha-topbar">
          <button type="button" class="ficha-topbar__back" data-action="back-from-ficha" aria-label="Volver">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polyline points="15 18 9 12 15 6"/>
            </svg>
            <span>Volver</span>
          </button>
          <button type="button" class="ficha-topbar__edit" data-action="edit-ficha" aria-label="Editar ficha del animal">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 20h9"/>
              <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>
            </svg>
            <span>Editar</span>
          </button>
        </div>

        <div class="ficha-identity">
          ${heroPhotoUrl
            ? `<button type="button" class="ficha-thumb-btn" data-open-lightbox="0" aria-label="Abrir galería (${photoCount} de 3 fotos) de chapeta ${esc(animal.chapeta)}">
                 <img src="${esc(heroPhotoUrl)}" alt="Foto principal de #${esc(animal.chapeta)}" decoding="async">
                 <span class="ficha-thumb-badge">
                   <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                     <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/>
                     <circle cx="12" cy="13" r="4"/>
                   </svg>
                   <span>${photoCount}/3</span>
                 </span>
               </button>`
            : `<button type="button" class="ficha-thumb-btn ficha-thumb-btn--empty" data-action="edit-ficha" aria-label="Agregar fotos de chapeta ${esc(animal.chapeta)}">
                 ${buildTagIconSVG('ficha-thumb-placeholder-svg')}
                 <span class="ficha-thumb-empty-label">+ Foto</span>
               </button>`}

          <div class="ficha-identity__info">
            <div class="ficha-identity__title-row">
              <h1 class="ficha-identity__chapeta">#${esc(animal.chapeta)}</h1>
              <span class="meta-pill meta-pill--cat">${esc(animal.categoria || 'Bovino')}</span>
            </div>
            ${animal.nombre ? `<p class="ficha-identity__nombre">${esc(animal.nombre)}</p>` : ''}
            <p class="ficha-identity__meta">${esc(metaLabel)}</p>
          </div>
        </div>

        <div class="ficha-quick-strip" role="group" aria-label="Resumen rápido del animal">
          <div class="ficha-quick-strip__item">
            <span class="ficha-quick-strip__label">Estado</span>
            <span class="${getEstadoBadgeClass(animal.estado)}">${esc(animal.estado)}</span>
          </div>
          <div class="ficha-quick-strip__item">
            <span class="ficha-quick-strip__label">Lote</span>
            <span class="ficha-quick-strip__val" title="${esc(loteValue)}">${esc(loteValue)}</span>
          </div>
          <div class="ficha-quick-strip__item">
            <span class="ficha-quick-strip__label">Último registro</span>
            <span class="ficha-quick-strip__val">${esc(lastRecordLabel)}</span>
          </div>
        </div>
      </article>

      ${state.fichaNotice ? `<div class="status-banner status-banner--ok" role="status" style="margin-top:0; margin-bottom:12px;">${esc(state.fichaNotice)}</div>` : ''}

      ${isInactive ? `
        <div class="baja-summary-box">
          <strong>Salida registrada: ${esc(animal.estado)}</strong>
          <div class="baja-summary-box__meta">
            ${animal.fecha_baja ? `Fecha: ${esc(formatDateDisplay(animal.fecha_baja))}` : ''}
            ${animal.valor_venta !== null && typeof animal.valor_venta !== 'undefined' && animal.valor_venta !== '' ? ` · Valor: <strong>${esc(formatCOP(animal.valor_venta))}</strong>` : ''}
          </div>
          ${animal.motivo_baja ? `<div>Motivo: ${esc(animal.motivo_baja)}</div>` : ''}
        </div>
      ` : ''}

      ${state.fichaPhotosError && state.fichaPhotosAnimalId === animal.id ? `
        <div class="warning-box" role="alert" style="margin-top:0; margin-bottom:12px;">
          <strong>No se pudieron cargar las fotos de este animal</strong>
          <div style="font-size: 0.86rem; margin-top: 4px; font-weight: 500;">
            ${esc(state.fichaPhotosErrorMsg || 'Ocurrió un inconveniente al leer el almacenamiento local.')}
          </div>
          <div class="btn-row" style="margin-top: 10px;">
            <button type="button" class="btn btn--secondary btn--sm" data-action="retry-ficha-photos">Reintentar</button>
          </div>
        </div>
      ` : ''}

      <div class="ficha-tabs-wrap">
        <div class="ficha-tabs" role="tablist" aria-label="Secciones de la ficha del animal">
          ${tabsHTML}
        </div>
      </div>

      <section id="ficha-tab-panel" class="ficha-tab-panel" role="tabpanel" aria-live="polite">
        ${renderFichaTabPanelHTML(animal, loadedPhotos)}
      </section>
    `;
  }

  /* ========================================================================
     Vista 4 — Bajas / Ventas (hato-bajas)
     ======================================================================== */

  function getBajasFilteredData() {
    const q = normalizeSearchText(state.bajaSearch);
    const typeFilter = state.bajaFilterType;

    const inactive = state.animals.filter((a) => a.estado !== 'Activo');
    const filtered = inactive
      .filter((a) => {
        if (typeFilter !== 'Todas' && a.estado !== typeFilter) return false;
        if (q && !a._searchText.includes(q)) return false;
        return true;
      })
      .sort((x, y) => {
        const fx = String(x.fecha_baja || x.updated_at || '');
        const fy = String(y.fecha_baja || y.updated_at || '');
        if (fy !== fx) return fy.localeCompare(fx);
        return compareChapeta(x, y);
      });

    const activeFiltersCount = typeFilter !== 'Todas' ? 1 : 0;
    const hasFilters = Boolean(q || activeFiltersCount > 0);
    const countText = `Mostrando <strong>${filtered.length}</strong> de <strong>${inactive.length}</strong> bajas`;

    return { inactive, filtered, activeFiltersCount, hasFilters, countText };
  }

  function renderBajasListInner(precomputed) {
    const { inactive, filtered } = precomputed || getBajasFilteredData();

    if (inactive.length === 0) {
      return `
        <div class="field-card empty-state">
          <h2 class="empty-state__title">Sin bajas ni ventas registradas</h2>
          <p class="empty-state__desc">Cuando venda, descarte o reporte la muerte de un animal, aparecerá aquí conservando toda su trazabilidad.</p>
        </div>
      `;
    }

    if (filtered.length === 0) {
      return `
        <div class="field-card empty-state">
          <h2 class="empty-state__title">Sin resultados en este filtro</h2>
          <p class="empty-state__desc">Pruebe otro tipo de salida o limpie el texto de búsqueda.</p>
          <div class="btn-row" style="justify-content:center;">
            <button type="button" class="btn btn--secondary btn--sm" data-action="clear-baja-filters">Limpiar filtros</button>
          </div>
        </div>
      `;
    }

    return filtered.map((a) => {
      const confirming = state.confirmReactivateId === a.id;
      return `
        <article class="baja-card">
          <div class="baja-card__head">
            <div>
              <div class="animal-card__top">
                <span class="animal-card__chapeta">#${esc(a.chapeta)}</span>
                ${a.nombre ? `<span class="animal-card__nombre">${esc(a.nombre)}</span>` : ''}
                <span class="${getEstadoBadgeClass(a.estado)}">${esc(a.estado)}</span>
              </div>
              <div class="animal-card__meta">
                <span class="meta-pill meta-pill--cat">${esc(a.categoria || '—')}</span>
                ${a.raza ? `<span class="meta-pill">${esc(a.raza)}</span>` : ''}
                ${a.fecha_baja ? `<span class="meta-pill">${esc(formatDateDisplay(a.fecha_baja))}</span>` : ''}
                ${a.valor_venta !== null && typeof a.valor_venta !== 'undefined' && a.valor_venta !== '' ? `<span class="meta-pill meta-pill--money">${esc(formatCOP(a.valor_venta))}</span>` : ''}
              </div>
              ${a.motivo_baja ? `<p class="baja-card__motivo">${esc(a.motivo_baja)}</p>` : ''}
            </div>
          </div>

          ${confirming ? `
            <div class="warning-box warning-box--action">
              <strong>¿Reactivar el animal #${esc(a.chapeta)}?</strong>
              <div>Volverá al estado <strong>Activo</strong> y se limpiarán los datos de baja.</div>
              <div class="btn-row" style="margin-top:8px;">
                <button type="button" class="btn btn--primary btn--sm" data-confirm-reactivate="${esc(a.id)}">Sí, reactivar</button>
                <button type="button" class="btn btn--secondary btn--sm" data-cancel-reactivate="1">Cancelar</button>
              </div>
            </div>
          ` : `
            <div class="btn-row" style="margin-top:10px;">
              <button type="button" class="btn btn--secondary btn--sm" data-open-ficha-baja="${esc(a.id)}">Ver ficha</button>
              <button type="button" class="btn btn--earth btn--sm" data-ask-reactivate="${esc(a.id)}">Reactivar animal</button>
            </div>
          `}
        </article>
      `;
    }).join('');
  }

  function updateBajasResultsInPlace() {
    const data = getBajasFilteredData();
    const countEl = document.getElementById('bajas-count-text');
    const toggleBtn = document.getElementById('btn-toggle-bajas-filters');
    const toggleLabel = document.getElementById('bajas-filters-btn-label');
    const clearBtn = document.getElementById('btn-clear-baja-filters');
    const wrap = document.getElementById('bajas-list-wrap');
    if (countEl) countEl.innerHTML = data.countText;
    if (toggleBtn) toggleBtn.classList.toggle('tiene-activos', data.activeFiltersCount > 0);
    if (toggleLabel) toggleLabel.textContent = data.activeFiltersCount > 0 ? `Filtros (${data.activeFiltersCount})` : 'Filtros';
    if (clearBtn) clearBtn.hidden = !data.hasFilters;
    if (wrap) wrap.innerHTML = renderBajasListInner(data);
  }

  function renderBajasView() {
    const data = getBajasFilteredData();
    const inactive = data.inactive;
    const activeCount = state.animals.length - inactive.length;
    const vendidas = inactive.filter((a) => a.estado === 'Vendido');
    const muertas = inactive.filter((a) => a.estado === 'Muerto').length;
    const descartes = inactive.filter((a) => a.estado === 'Descarte').length;
    const totalVentas = vendidas.reduce((acc, a) => {
      const n = Number(a.valor_venta);
      return Number.isFinite(n) && n > 0 ? acc + n : acc;
    }, 0);

    const bajaOptions = ['Todas'].concat(BAJA_TYPES).map((t) => {
      const label = t === 'Todas' ? 'Todos los tipos de salida' : t;
      return `<option value="${esc(t)}"${state.bajaFilterType === t ? ' selected' : ''}>${esc(label)}</option>`;
    }).join('');
    const filtrosLabel = data.activeFiltersCount > 0 ? `Filtros (${data.activeFiltersCount})` : 'Filtros';

    return `
      <header class="view-header hato-header-row--compact">
        <div class="hato-header-row__title-wrap">
          <h1 class="view-header__title">Bajas / Ventas</h1>
        </div>
        ${activeCount > 0 ? `
          <button type="button" class="btn btn--danger btn--sm" id="btn-toggle-new-baja">
            ${state.showNewBajaForm ? 'Cerrar' : '+ Registrar baja'}
          </button>
        ` : ''}
      </header>

      ${state.bajaNotice ? `<div class="status-banner status-banner--ok" role="status">${esc(state.bajaNotice)}</div>` : ''}

      ${state.showNewBajaForm ? `<div class="field-card">${renderBajaFormHTML('', 'bajas', true)}</div>` : ''}

      <div class="baja-metrics">
        <div class="metric-box">
          <span class="metric-box__num">${inactive.length}</span>
          <span class="metric-box__label">Bajas</span>
        </div>
        <div class="metric-box metric-box--added">
          <span class="metric-box__num">${vendidas.length}</span>
          <span class="metric-box__label">Vendidos</span>
        </div>
        <div class="metric-box">
          <span class="metric-box__num">${muertas}</span>
          <span class="metric-box__label">Muertos</span>
        </div>
        <div class="metric-box metric-box--updated">
          <span class="metric-box__num">${descartes}</span>
          <span class="metric-box__label">Descarte</span>
        </div>
      </div>

      ${totalVentas > 0 ? `<div class="sales-total-bar">Total ventas registradas: <strong>${esc(formatCOP(totalVentas))}</strong></div>` : ''}

      <div class="search-box search-box--compact">
        <svg class="search-box__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="11" cy="11" r="8"/>
          <line x1="21" y1="21" x2="16.65" y2="16.65"/>
        </svg>
        <input type="search" id="input-baja-search" class="form-input search-box__input" placeholder="Buscar chapeta, nombre o motivo…" value="${esc(state.bajaSearch)}" aria-label="Buscar en bajas y ventas">
        <button type="button" id="btn-clear-baja-search" class="search-box__clear" aria-label="Limpiar búsqueda de bajas"${state.bajaSearch ? '' : ' hidden'}>✕</button>
      </div>

      <div class="barra-herramientas">
        <div id="bajas-count-text" class="barra-herramientas__conteo">${data.countText}</div>
        <button
          type="button"
          id="btn-toggle-bajas-filters"
          class="btn-desplegable${data.activeFiltersCount > 0 ? ' tiene-activos' : ''}"
          aria-expanded="${state.bajasFiltersOpen ? 'true' : 'false'}"
          aria-controls="bajas-filters-panel"
        >
          <span id="bajas-filters-btn-label">${esc(filtrosLabel)}</span>
          <span class="btn-desplegable__flecha" aria-hidden="true">▼</span>
        </button>
      </div>

      <section id="bajas-filters-panel" class="panel-desplegable" aria-label="Filtros de bajas y ventas"${state.bajasFiltersOpen ? '' : ' hidden'}>
        <div class="panel-desplegable__header">
          <h2 class="panel-desplegable__titulo">Filtros de salidas</h2>
          <button type="button" id="btn-clear-baja-filters" class="btn-link panel-desplegable__limpiar" data-action="clear-baja-filters"${data.hasFilters ? '' : ' hidden'}>Limpiar</button>
        </div>
        <div class="panel-desplegable__campo">
          <label class="panel-desplegable__label" for="select-baja-filter">Tipo de salida</label>
          <select id="select-baja-filter" class="form-input form-select panel-desplegable__select">
            ${bajaOptions}
          </select>
        </div>
      </section>

      <div id="bajas-list-wrap">${renderBajasListInner(data)}</div>
    `;
  }

  /* ========================================================================
     Vista 5 — Grupos y Lotes (hato-lotes)
     ======================================================================== */

  function getBulkFilteredAnimals() {
    const q = normalizeSearchText(state.bulkSearch);
    const src = state.bulkSourceLote;
    return state.animals.filter((a) => {
      if (a.estado !== 'Activo') return false;
      if (src === SIN_LOTE_FILTER_TOKEN) {
        if ((a.lote || '').trim() !== '') return false;
      } else if (src !== 'Todos') {
        if ((a.lote || '').trim() !== src) return false;
      }
      if (q && !a._searchText.includes(q)) return false;
      return true;
    });
  }

  function renderBulkListInner() {
    const list = getBulkFilteredAnimals();
    if (list.length === 0) {
      return `<div class="empty-state-inline">No hay animales activos en este filtro.</div>`;
    }
    return list.map((a) => {
      const checked = state.bulkSelectedIds.has(a.id);
      return `
        <label class="bulk-row${checked ? ' is-selected' : ''}">
          <input type="checkbox" class="bulk-row__check" data-bulk-id="${esc(a.id)}"${checked ? ' checked' : ''}>
          <span class="bulk-row__info">
            <span class="bulk-row__title"><strong>#${esc(a.chapeta)}</strong>${a.nombre ? ` · ${esc(a.nombre)}` : ''}</span>
            <span class="bulk-row__sub">${esc(a.categoria || '—')} · ${esc(a.lote || 'Sin lote')}</span>
          </span>
        </label>
      `;
    }).join('');
  }

  function renderLotesView() {
    const { counts, sinLote } = getActiveCountsByLote();
    const effectiveLotes = getEffectiveLotes();
    const destDefault = state.bulkDestLote || state.lotes[0] || '';

    const loteCardsHTML = state.lotes.map((name) => {
      const activeCount = counts.get(name) || 0;
      const isRenaming = state.renamingLote === name;

      if (isRenaming) {
        return `
          <div class="lote-card lote-card--editing">
            <form class="lote-rename-form" data-rename-old="${esc(name)}">
              <label class="form-label" for="input-rename-lote">Renombrar "${esc(name)}"</label>
              <input type="text" id="input-rename-lote" class="form-input" maxlength="60" value="${esc(name)}" required>
              <p class="form-hint">Se actualizará automáticamente en los ${activeCount} animal(es) activo(s) asignados.</p>
              <div class="btn-row">
                <button type="submit" class="btn btn--primary btn--sm">Guardar nombre</button>
                <button type="button" class="btn btn--secondary btn--sm" data-cancel-rename="1">Cancelar</button>
              </div>
            </form>
          </div>
        `;
      }

      return `
        <div class="lote-card">
          <button type="button" class="lote-card__main" data-open-lote="${esc(name)}">
            <div>
              <span class="lote-card__name">${esc(name)}</span>
              <span class="lote-card__hint">Tocar para ver estos animales →</span>
            </div>
            <div class="lote-card__count">
              <strong>${activeCount}</strong>
              <span>${activeCount === 1 ? 'activo' : 'activos'}</span>
            </div>
          </button>
          <div class="lote-card__actions">
            <button type="button" class="btn btn--secondary btn--sm" data-start-rename="${esc(name)}">Renombrar</button>
            <button
              type="button"
              class="btn btn--danger btn--sm"
              data-delete-lote="${esc(name)}"
              ${activeCount > 0 ? 'disabled title="Vacíe el lote para eliminar"' : ''}
            >
              ${activeCount > 0 ? 'Con animales' : 'Eliminar'}
            </button>
          </div>
        </div>
      `;
    }).join('');

    // Lotes que existen en animales (ej. llegados por fusión) pero no estaban aún en config['lotes']
    const extraLotes = effectiveLotes.filter((n) => !state.lotes.includes(n));
    const extraCardsHTML = extraLotes.map((name) => {
      const c = counts.get(name) || 0;
      return `
        <div class="lote-card">
          <button type="button" class="lote-card__main" data-open-lote="${esc(name)}">
            <div>
              <span class="lote-card__name">${esc(name)}</span>
              <span class="lote-card__hint">Presente en animales · tocar para filtrar →</span>
            </div>
            <div class="lote-card__count">
              <strong>${c}</strong>
              <span>activos</span>
            </div>
          </button>
          <div class="lote-card__actions">
            <button type="button" class="btn btn--primary btn--sm" data-adopt-lote="${esc(name)}">Añadir a lista</button>
          </div>
        </div>
      `;
    }).join('');

    const sinLoteCardHTML = sinLote > 0 ? `
      <div class="lote-card lote-card--muted">
        <button type="button" class="lote-card__main" data-open-lote="${SIN_LOTE_FILTER_TOKEN}">
          <div>
            <span class="lote-card__name">Sin lote asignado</span>
            <span class="lote-card__hint">Animales activos sin grupo · tocar para ver →</span>
          </div>
          <div class="lote-card__count">
            <strong>${sinLote}</strong>
            <span>${sinLote === 1 ? 'activo' : 'activos'}</span>
          </div>
        </button>
      </div>
    ` : '';

    const totalActivos = state.animals.filter((a) => a.estado === 'Activo').length;
    const isNewLoteOpen = Boolean(state.lotesNewPanelOpen || state.lotesError);

    return `
      <header class="view-header hato-header-row--compact">
        <div class="hato-header-row__title-wrap">
          <h1 class="view-header__title">Grupos y lotes</h1>
        </div>
        <button type="button" id="btn-toggle-bulk-mode" class="btn ${state.bulkMoveMode ? 'btn--secondary' : 'btn--earth'} btn--sm">
          ${state.bulkMoveMode ? 'Volver a lotes' : 'Mover varios'}
        </button>
      </header>

      ${state.lotesNotice ? `<div class="status-banner status-banner--ok" role="status">${esc(state.lotesNotice)}</div>` : ''}
      ${state.lotesError ? `<div class="status-banner status-banner--error" role="alert">${esc(state.lotesError)}</div>` : ''}

      ${state.bulkMoveMode ? `
        <article class="field-card field-card--highlight">
          <div class="field-card__header">
            <div>
              <h2 class="field-card__title">Mover varios animales de lote</h2>
              <p class="field-card__subtitle">Marque los animales con casillas grandes y elija el lote destino para agilizar el trabajo de corral.</p>
            </div>
          </div>

          <div class="form-grid form-grid--two">
            <div class="form-field">
              <label class="form-label" for="bulk-source-lote">Mostrar animales de</label>
              <select id="bulk-source-lote" class="form-input form-select">
                <option value="Todos"${state.bulkSourceLote === 'Todos' ? ' selected' : ''}>Todos los activos</option>
                ${effectiveLotes.map((l) => `<option value="${esc(l)}"${state.bulkSourceLote === l ? ' selected' : ''}>${esc(l)}</option>`).join('')}
                ${sinLote > 0 ? `<option value="${SIN_LOTE_FILTER_TOKEN}"${state.bulkSourceLote === SIN_LOTE_FILTER_TOKEN ? ' selected' : ''}>Sin lote asignado</option>` : ''}
              </select>
            </div>
            <div class="form-field">
              <label class="form-label" for="bulk-dest-lote">Lote destino</label>
              <select id="bulk-dest-lote" class="form-input form-select">
                ${state.lotes.map((l) => `<option value="${esc(l)}"${destDefault === l ? ' selected' : ''}>${esc(l)}</option>`).join('')}
                <option value=""${destDefault === '' ? ' selected' : ''}>Sin lote asignado</option>
              </select>
            </div>
          </div>

          <div class="search-box search-box--compact" style="margin-top: 12px;">
            <svg class="search-box__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="8"/>
              <line x1="21" y1="21" x2="16.65" y2="16.65"/>
            </svg>
            <input type="search" id="input-bulk-search" class="form-input search-box__input" placeholder="Filtrar por chapeta o nombre…" value="${esc(state.bulkSearch)}" aria-label="Filtrar animales para mover">
            <button type="button" id="btn-clear-bulk-search" class="search-box__clear" aria-label="Limpiar búsqueda"${state.bulkSearch ? '' : ' hidden'}>✕</button>
          </div>

          <div class="bulk-toolbar">
            <span id="bulk-selected-count" class="bulk-toolbar__count">${state.bulkSelectedIds.size} seleccionado(s)</span>
            <div class="bulk-toolbar__btns">
              <button type="button" id="btn-bulk-select-all" class="btn btn--secondary btn--sm">Seleccionar visibles</button>
              <button type="button" id="btn-bulk-clear-all" class="btn btn--secondary btn--sm">Desmarcar</button>
            </div>
          </div>

          <div id="bulk-animals-list" class="bulk-list">${renderBulkListInner()}</div>

          <div class="btn-row" style="margin-top: 14px;">
            <button type="button" id="btn-bulk-apply-move" class="btn btn--primary btn--full"${state.bulkSelectedIds.size === 0 ? ' disabled' : ''}>
              Mover ${state.bulkSelectedIds.size} animal(es) al lote elegido
            </button>
          </div>
        </article>
      ` : `
        <div class="barra-herramientas">
          <div class="barra-herramientas__conteo"><strong>${state.lotes.length}</strong> ${state.lotes.length === 1 ? 'lote' : 'lotes'} · <strong>${totalActivos}</strong> ${totalActivos === 1 ? 'activo' : 'activos'}</div>
          <button
            type="button"
            id="btn-toggle-new-lote"
            class="btn-desplegable"
            aria-expanded="${isNewLoteOpen ? 'true' : 'false'}"
            aria-controls="lotes-new-panel"
          >
            <span>+ Nuevo lote</span>
            <span class="btn-desplegable__flecha" aria-hidden="true">▼</span>
          </button>
        </div>

        <section id="lotes-new-panel" class="panel-desplegable" aria-label="Crear nuevo lote"${isNewLoteOpen ? '' : ' hidden'}>
          <form id="form-new-lote">
            <label class="panel-desplegable__label" for="input-new-lote-name">Nombre del nuevo lote</label>
            <div class="inline-add-row">
              <input type="text" id="input-new-lote-name" class="form-input" maxlength="60" placeholder="Ej. Destete, Engorde, Maternidad…" required>
              <button type="submit" id="btn-add-lote" class="btn btn--primary btn--sm">Crear</button>
            </div>
          </form>
        </section>

        <div class="lotes-grid">
          ${loteCardsHTML}
          ${extraCardsHTML}
          ${sinLoteCardHTML}
        </div>
      `}
    `;
  }

  /* ========================================================================
     Punto de Entrada de Renderizado
     ======================================================================== */

  function renderView(viewName, params, outletArg) {
    const outlet = outletArg || (typeof document !== 'undefined' ? document.getElementById('view-outlet') : null);
    if (!outlet) return;
    disconnectListObserver();
    state.activeView = viewName;

    if (viewName !== 'hato-ficha') {
      if (FOTOS.getScopeSize(PHOTO_SCOPE_FICHA) > 0 || state.fichaPhotosAnimalId !== null || state.fichaPhotosLoaded) {
        releaseFichaPhotos();
      }
      if (global.CG_PESAJES && typeof global.CG_PESAJES.resetFichaState === 'function') {
        global.CG_PESAJES.resetFichaState();
      }
      if (global.CG_SANIDAD && typeof global.CG_SANIDAD.resetFichaState === 'function') {
        global.CG_SANIDAD.resetFichaState();
      }
    }

    if (viewName === 'hato-lista') {
      outlet.innerHTML = renderListaView();
      return;
    }
    if (viewName === 'hato-nuevo') {
      outlet.innerHTML = renderNuevoView();
      return;
    }
    if (viewName === 'hato-ficha') {
      if (params && params.animalId && params.animalId !== state.selectedAnimalId) {
        setSelectedAnimalId(params.animalId, params.returnView);
      } else if (state.fichaPhotosAnimalId && state.fichaPhotosAnimalId !== state.selectedAnimalId) {
        releaseFichaPhotos();
      }
      outlet.innerHTML = renderFichaView();
      const needsPhotos = state.selectedAnimalId && (
        !state.fichaPhotosLoaded ||
        state.fichaPhotosAnimalId !== state.selectedAnimalId
      );
      if (needsPhotos && !state.fichaPhotosLoading) {
        const targetId = state.selectedAnimalId;
        const reqToken = fichaPhotosRequestSeq + 1;
        loadFichaPhotos(targetId).then(() => {
          if (
            fichaPhotosRequestSeq === reqToken &&
            state.activeView === 'hato-ficha' &&
            state.selectedAnimalId === targetId
          ) {
            host.rerenderCurrentView(false);
          }
        });
      }
      return;
    }
    if (viewName === 'hato-bajas') {
      outlet.innerHTML = renderBajasView();
      return;
    }
    if (viewName === 'hato-lotes') {
      outlet.innerHTML = renderLotesView();
    }
  }

  /* ========================================================================
     Manejadores de Eventos por Vista
     ======================================================================== */

  async function submitBajaForm(formEl, prefix) {
    const animalSelect = formEl.querySelector(`#${prefix}-baja-animal`);
    const animalId = animalSelect ? animalSelect.value.trim() : '';
    const tipoInput = formEl.querySelector(`input[name="${prefix}_tipo_baja"]:checked`);
    const fechaInput = formEl.querySelector(`#${prefix}-fecha-baja`);
    const valorInput = formEl.querySelector(`#${prefix}-valor-venta`);
    const motivoInput = formEl.querySelector(`#${prefix}-motivo-baja`);

    if (!animalId) {
      host.showToast('Seleccione el animal para registrar la baja.');
      return;
    }
    const animal = state.animalsById.get(animalId);
    if (!animal) {
      host.showToast('Animal no encontrado.');
      return;
    }

    const tipo = tipoInput ? tipoInput.value : 'Vendido';
    const fechaBaja = fechaInput && fechaInput.value ? fechaInput.value.trim() : getTodayLocalISO();
    const todayISO = getTodayLocalISO();
    if (fechaBaja > todayISO) {
      host.showToast('La fecha de baja no puede ser futura.');
      return;
    }

    const rawValor = valorInput ? valorInput.value.trim() : '';
    let valorVenta = null;
    if (rawValor !== '') {
      const parsed = Number(rawValor);
      if (!Number.isFinite(parsed) || parsed < 0) {
        host.showToast('El valor de venta debe ser un número válido mayor o igual a 0.');
        return;
      }
      valorVenta = Math.round(parsed);
    }

    const motivoBaja = motivoInput ? motivoInput.value.trim() : '';

    try {
      const cleanRecord = Object.assign({}, animal, {
        estado: BAJA_TYPES.includes(tipo) ? tipo : 'Vendido',
        fecha_baja: fechaBaja,
        motivo_baja: motivoBaja,
        valor_venta: valorVenta,
        deleted: false
      });
      delete cleanRecord._searchText;

      const saved = await DB.put('animales', cleanRecord);
      upsertAnimalInMemory(saved);
      await host.refreshStats();

      if (prefix === 'ficha') {
        state.fichaInlinePanel = null;
        state.fichaNotice = `Salida registrada como "${saved.estado}" el ${formatDateDisplay(fechaBaja)}.`;
      } else {
        state.showNewBajaForm = false;
        state.bajaNotice = `Baja registrada para #${saved.chapeta} (${saved.estado}).`;
      }

      host.rerenderCurrentView(false);
      host.showToast(`#${saved.chapeta} marcado como ${saved.estado}.`);
    } catch (err) {
      host.reportError(err, 'Error registrando baja/venta');
    }
  }

  async function reactivateAnimal(animalId, sourceContext) {
    const animal = state.animalsById.get(animalId);
    if (!animal) return;
    try {
      const cleanRecord = Object.assign({}, animal, {
        estado: 'Activo',
        fecha_baja: '',
        motivo_baja: '',
        valor_venta: null,
        deleted: false
      });
      delete cleanRecord._searchText;

      const saved = await DB.put('animales', cleanRecord);
      upsertAnimalInMemory(saved);
      await host.refreshStats();

      state.confirmReactivateId = null;
      if (sourceContext === 'ficha') {
        state.fichaNotice = `Animal #${saved.chapeta} reactivado al hato activo.`;
      } else {
        state.bajaNotice = `Animal #${saved.chapeta} reactivado correctamente.`;
      }
      host.rerenderCurrentView(false);
      host.showToast(`#${saved.chapeta} reactivado.`);
    } catch (err) {
      host.reportError(err, 'Error reactivando animal');
    }
  }

  function hasOptionValue(selectEl, value) {
    if (!selectEl || !value) return false;
    for (let i = 0; i < selectEl.options.length; i += 1) {
      if (selectEl.options[i].value === value) return true;
    }
    return false;
  }

  function syncDraftFromFormDOM() {
    if (!state.formDraft) return;
    const chap = document.getElementById('input-animal-chapeta');
    const nom = document.getElementById('input-animal-nombre');
    const razaSel = document.getElementById('select-animal-raza');
    const razaOtra = document.getElementById('input-animal-raza-otra');
    const nac = document.getElementById('input-animal-nacimiento');
    const hie = document.getElementById('input-animal-hierro');
    const lot = document.getElementById('select-animal-lote');
    const madreSel = document.getElementById('select-animal-madre');
    const madreLibre = document.getElementById('input-animal-madre-libre');
    const padreSel = document.getElementById('select-animal-padre');
    const padreLibre = document.getElementById('input-animal-padre-libre');
    const obs = document.getElementById('input-animal-observaciones');

    if (chap) state.formDraft.chapeta = chap.value;
    if (nom) state.formDraft.nombre = nom.value;
    if (razaSel) state.formDraft.razaPreset = razaSel.value;
    if (razaOtra) state.formDraft.razaCustom = razaOtra.value;
    if (nac) state.formDraft.fecha_nacimiento = nac.value;
    if (hie) state.formDraft.hierro = hie.value;
    if (lot) state.formDraft.lote = lot.value;
    if (madreSel && (madreSel.value || !state.formDraft.madre_id || hasOptionValue(madreSel, state.formDraft.madre_id))) {
      state.formDraft.madre_id = madreSel.value;
    }
    if (madreLibre) state.formDraft.madre = madreLibre.value;
    if (padreSel && (padreSel.value || !state.formDraft.padre_id || hasOptionValue(padreSel, state.formDraft.padre_id))) {
      state.formDraft.padre_id = padreSel.value;
    }
    if (padreLibre) state.formDraft.padre = padreLibre.value;
    if (obs) state.formDraft.observaciones = obs.value;
  }

  function refreshDuplicateWarningDOM() {
    const box = document.getElementById('chapeta-dup-warning');
    if (!box || !state.formDraft) return;
    const dup = findActiveDuplicateByChapeta(state.formDraft.chapeta, state.editingAnimalId);
    state.duplicateWarningAnimal = dup;
    if (!dup) {
      box.innerHTML = '';
      return;
    }
    const confirmed = DB.normalizeChapeta(state.duplicateConfirmedChapeta) === DB.normalizeChapeta(state.formDraft.chapeta);
    box.innerHTML = `
      <div class="warning-box" role="alert">
        <strong>Aviso: chapeta ya registrada en activos</strong>
        <div>
          Ya existe el animal activo <strong>#${esc(dup.chapeta)}</strong>${dup.nombre ? ` (${esc(dup.nombre)})` : ''}${dup.lote ? ` · Lote: ${esc(dup.lote)}` : ''}.
          ${confirmed
            ? '<span class="warning-box__confirmed">Confirmado: puede guardar con esta chapeta.</span>'
            : 'Verifique si es un error o confirme que desea continuar.'}
        </div>
      </div>
    `;
  }

  function setAnimalSaveButtonsDisabled(disabled) {
    const saveBtn = document.getElementById('btn-guardar-animal');
    const confirmDupBtn = document.getElementById('btn-confirm-dup-save');
    if (saveBtn) {
      saveBtn.disabled = disabled;
      const labelSpan = saveBtn.querySelector('span');
      if (labelSpan) {
        if (disabled) {
          labelSpan.textContent = 'Guardando…';
        } else {
          labelSpan.textContent = state.editingAnimalId ? 'Guardar cambios de la ficha' : 'Guardar animal';
        }
      }
    }
    if (confirmDupBtn) {
      confirmDupBtn.disabled = disabled;
    }
  }

  async function handlePhotoSelected(slotNum, file) {
    if (!file) return;
    const sessionDraft = state.formDraft;
    state.slotCompressing[slotNum] = true;
    updatePhotoSlotDOM(slotNum);

    try {
      const compressed = await FOTOS.compressImageFile(file);
      if (state.formDraft !== sessionDraft) {
        return;
      }
      const prev = state.pendingPhotoSlots[slotNum];
      revokePendingSlotPreview(prev);

      draftPhotoSeq += 1;
      const previewKey = `draft-slot-${slotNum}-${draftPhotoSeq}`;
      const previewStamp = String(draftPhotoSeq);
      const previewUrl = FOTOS.getOrCreateUrl({
        id: previewKey,
        blob: compressed.blob,
        updated_at: previewStamp
      }, PHOTO_SCOPE_FORM);

      state.pendingPhotoSlots[slotNum] = {
        status: 'new',
        existingId: prev && prev.existingId ? prev.existingId : null,
        previewKey,
        updated_at: previewStamp,
        blob: compressed.blob,
        mime: compressed.mime,
        size_bytes: compressed.size_bytes,
        width: compressed.width,
        height: compressed.height,
        previewUrl
      };

      host.showToast(`Foto ${slotNum} comprimida (${FOTOS.formatBytesKB(compressed.size_bytes)} · ${FOTOS.getPhotoFormatLabel(compressed.mime)}).`);
    } catch (err) {
      if (state.formDraft === sessionDraft) {
        host.reportError(err, `Error procesando foto ${slotNum}`);
      }
    } finally {
      state.slotCompressing[slotNum] = false;
      if (state.formDraft === sessionDraft) {
        updatePhotoSlotDOM(slotNum);
      }
    }
  }

  async function handleSaveAnimalForm(event) {
    if (event && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
    if (state.isSavingAnimal) {
      return;
    }

    syncDraftFromFormDOM();
    const d = state.formDraft;
    if (!d) return;
    state.formError = '';

    const chapeta = String(d.chapeta || '').trim();
    if (!chapeta) {
      state.formError = 'La chapeta / número es obligatoria.';
      host.rerenderCurrentView(false);
      const el = document.getElementById('input-animal-chapeta');
      if (el) el.focus();
      return;
    }

    // Verificar si alguna foto se sigue comprimiendo
    if (state.slotCompressing[1] || state.slotCompressing[2] || state.slotCompressing[3]) {
      host.showToast('Espere un segundo mientras termina de comprimirse la foto.');
      return;
    }

    const todayISO = getTodayLocalISO();
    if (d.fecha_nacimiento && d.fecha_nacimiento > todayISO) {
      state.formError = 'La fecha de nacimiento no puede ser posterior a hoy.';
      host.rerenderCurrentView(false);
      return;
    }

    // Verificar chapeta duplicada en activos
    const dup = findActiveDuplicateByChapeta(chapeta, state.editingAnimalId);
    const dupConfirmed = Boolean(dup && DB.normalizeChapeta(state.duplicateConfirmedChapeta) === DB.normalizeChapeta(chapeta));
    if (dup && !dupConfirmed) {
      state.duplicateWarningAnimal = dup;
      const confirmBox = document.getElementById('dup-confirm-box');
      if (confirmBox) {
        confirmBox.hidden = false;
        confirmBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else {
        host.rerenderCurrentView(false);
        const retryBox = document.getElementById('dup-confirm-box');
        if (retryBox) retryBox.hidden = false;
      }
      host.showToast(`La chapeta #${dup.chapeta} ya existe en activos. Confirme para continuar.`);
      return;
    }

    state.isSavingAnimal = true;
    setAnimalSaveButtonsDisabled(true);

    try {
      const razaFinal = d.razaPreset === 'Otra'
        ? (String(d.razaCustom || '').trim() || 'Otra')
        : d.razaPreset;

      const hierroFinal = String(d.hierro || '').trim();
      const wasEditing = Boolean(state.editingAnimalId);
      const existing = state.editingAnimalId ? state.animalsById.get(state.editingAnimalId) : null;
      const targetAnimalId = state.editingAnimalId || DB.generateUUIDv4();

      // Objeto del store "animales": NUNCA incluir fotos aquí
      const animalRecord = Object.assign({}, existing || {}, {
        id: targetAnimalId,
        chapeta,
        nombre: String(d.nombre || '').trim(),
        sexo: d.sexo === 'Macho' ? 'Macho' : 'Hembra',
        categoria: d.categoria,
        raza: razaFinal,
        fecha_nacimiento: String(d.fecha_nacimiento || '').trim(),
        hierro: hierroFinal,
        lote: String(d.lote || '').trim(),
        madre_id: String(d.madre_id || '').trim(),
        madre: String(d.madre || '').trim(),
        padre_id: String(d.padre_id || '').trim(),
        padre: String(d.padre || '').trim(),
        estado: existing ? (existing.estado || 'Activo') : 'Activo',
        observaciones: String(d.observaciones || '').trim(),
        deleted: false
      });
      delete animalRecord._searchText;

      // Preparar arreglos en memoria ANTES de abrir la transacción IndexedDB
      const photosToPut = [];
      const photoIdsToDelete = [];
      const replacedPhotoIds = [];

      for (let slotNum = 1; slotNum <= 3; slotNum += 1) {
        const slot = state.pendingPhotoSlots[slotNum];
        if (!slot) continue;

        if (slot.status === 'new' && slot.blob) {
          const photoPayload = {
            animal_id: targetAnimalId,
            orden: slotNum,
            blob: slot.blob,
            mime: slot.mime || slot.blob.type || 'image/webp',
            size_bytes: slot.size_bytes || slot.blob.size,
            width: slot.width || 0,
            height: slot.height || 0,
            deleted: false
          };
          if (slot.existingId) {
            photoPayload.id = slot.existingId;
            replacedPhotoIds.push(slot.existingId);
          }
          photosToPut.push(photoPayload);
        } else if (slot.status === 'removed' && slot.existingId) {
          photoIdsToDelete.push(slot.existingId);
        }
      }

      // Guardado atómico único en ['animales', 'fotos']
      const { animal: savedAnimal } = await DB.saveAnimalWithPhotos(
        animalRecord,
        photosToPut,
        photoIdsToDelete
      );

      // Revocar URLs de fotos eliminadas o reemplazadas tras confirmar la transacción
      photoIdsToDelete.forEach((id) => FOTOS.revokeById(id));
      replacedPhotoIds.forEach((id) => FOTOS.revokeById(id));

      if (hierroFinal) {
        state.ultimoHierro = hierroFinal;
        try {
          await DB.setConfigValue('ultimo_hierro', hierroFinal);
        } catch (_cfgErr) { /* noop: no revertir animal ya guardado */ }
      }

      discardFormChanges();

      upsertAnimalInMemory(savedAnimal);
      setSelectedAnimalId(savedAnimal.id, state.fichaReturnView || 'hato-lista');
      await refreshAnimalPhotosInMemory(savedAnimal.id);
      await host.refreshStats();

      if (wasEditing) {
        host.navigateBackOrTo(
          'hato-ficha',
          { animalId: savedAnimal.id, returnView: state.fichaReturnView || 'hato-lista' },
          { replace: true }
        );
      } else {
        host.navigateToView('hato-ficha', { replace: true });
      }
      host.showToast(wasEditing ? `Ficha #${savedAnimal.chapeta} actualizada.` : `Animal #${savedAnimal.chapeta} guardado.`);
    } catch (err) {
      const isQuota = err && (err.name === 'QuotaExceededError' || err.code === 'QUOTA_EXCEEDED' || /quota/i.test(err.message || ''));
      const userMsg = isQuota
        ? 'No hay espacio suficiente en el teléfono para guardar el animal con sus fotos. No se guardó nada a medias; libere espacio o reduzca las fotos e intente nuevamente.'
        : (err && err.message ? err.message : 'No se pudo guardar el registro. No se guardaron cambios parciales.');
      state.formError = userMsg;
      host.reportError(err, 'Error guardando animal');
      state.isSavingAnimal = false;
      host.rerenderCurrentView(false);
      const errBanner = document.querySelector('#form-animal .status-banner--error');
      if (errBanner && typeof errBanner.scrollIntoView === 'function') {
        errBanner.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      host.showToast(isQuota ? 'Espacio insuficiente en el teléfono.' : 'No se pudo guardar el animal.');
    } finally {
      state.isSavingAnimal = false;
      setAnimalSaveButtonsDisabled(false);
    }
  }

  function bindListaEvents(outlet) {
    setupListSentinelObserver();

    const searchInput = outlet.querySelector('#input-hato-search');
    const clearSearchBtn = outlet.querySelector('#btn-clear-search');
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        state.searchQuery = searchInput.value;
        state.visibleLimit = LIST_PAGE_SIZE;
        if (clearSearchBtn) clearSearchBtn.hidden = !state.searchQuery;
        if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(updateListResultsInPlace, 60);
      });
    }
    if (clearSearchBtn) {
      clearSearchBtn.addEventListener('click', () => {
        state.searchQuery = '';
        state.visibleLimit = LIST_PAGE_SIZE;
        if (searchInput) {
          searchInput.value = '';
          searchInput.focus();
        }
        clearSearchBtn.hidden = true;
        updateListResultsInPlace();
      });
    }

    const toggleFiltersBtn = outlet.querySelector('#btn-toggle-hato-filters');
    const filtersPanel = outlet.querySelector('#hato-filters-panel');
    if (toggleFiltersBtn && filtersPanel) {
      toggleFiltersBtn.addEventListener('click', () => {
        state.filtersPanelOpen = !state.filtersPanelOpen;
        toggleFiltersBtn.setAttribute('aria-expanded', state.filtersPanelOpen ? 'true' : 'false');
        filtersPanel.hidden = !state.filtersPanelOpen;
      });
    }

    const catSelect = outlet.querySelector('#select-filter-cat');
    if (catSelect) {
      catSelect.addEventListener('change', () => {
        state.filterCategoria = catSelect.value || 'Todas';
        state.visibleLimit = LIST_PAGE_SIZE;
        updateListResultsInPlace();
      });
    }

    const loteSelect = outlet.querySelector('#select-filter-lote');
    if (loteSelect) {
      loteSelect.addEventListener('change', () => {
        state.filterLote = loteSelect.value || 'Todos';
        state.visibleLimit = LIST_PAGE_SIZE;
        updateListResultsInPlace();
      });
    }

    const toggleInactive = outlet.querySelector('#toggle-show-inactive');
    if (toggleInactive) {
      toggleInactive.addEventListener('change', () => {
        state.showInactive = toggleInactive.checked;
        state.visibleLimit = LIST_PAGE_SIZE;
        updateListResultsInPlace();
      });
    }

    setOutletHandlers(outlet, (e) => {
      const openBtn = e.target.closest('[data-open-ficha]');
      if (openBtn) {
        const id = openBtn.getAttribute('data-open-ficha');
        if (id) {
          setSelectedAnimalId(id, 'hato-lista');
          host.navigateToView('hato-ficha');
        }
        return;
      }

      if (e.target.closest('#btn-hato-load-more')) {
        appendNextListPage();
        return;
      }

      const clearChipBtn = e.target.closest('[data-clear-filter]');
      if (clearChipBtn) {
        const filterKey = clearChipBtn.getAttribute('data-clear-filter');
        if (filterKey === 'categoria') {
          state.filterCategoria = 'Todas';
          const catEl = document.getElementById('select-filter-cat');
          if (catEl) catEl.value = 'Todas';
        } else if (filterKey === 'lote') {
          state.filterLote = 'Todos';
          const loteEl = document.getElementById('select-filter-lote');
          if (loteEl) loteEl.value = 'Todos';
        } else if (filterKey === 'inactive') {
          state.showInactive = false;
          const inactiveEl = document.getElementById('toggle-show-inactive');
          if (inactiveEl) inactiveEl.checked = false;
        }
        state.visibleLimit = LIST_PAGE_SIZE;
        updateListResultsInPlace();
        return;
      }

      if (e.target.closest('[data-action="goto-new-animal"]')) {
        prepareCreateMode();
        host.navigateToView('hato-nuevo', { keepEditing: true });
        return;
      }

      if (e.target.closest('[data-action="clear-list-filters"]')) {
        state.searchQuery = '';
        state.filterCategoria = 'Todas';
        state.filterLote = 'Todos';
        state.showInactive = false;
        state.visibleLimit = LIST_PAGE_SIZE;
        host.rerenderCurrentView(false);
      }
    }, null);
  }

  function bindNuevoEvents(outlet) {
    const form = outlet.querySelector('#form-animal');
    if (form) {
      form.addEventListener('submit', handleSaveAnimalForm);
      form.addEventListener('input', syncDraftFromFormDOM);
      form.addEventListener('change', syncDraftFromFormDOM);
    }

    const chapInput = outlet.querySelector('#input-animal-chapeta');
    if (chapInput) {
      chapInput.addEventListener('input', () => {
        state.formDraft.chapeta = chapInput.value;
        if (DB.normalizeChapeta(state.duplicateConfirmedChapeta) !== DB.normalizeChapeta(chapInput.value)) {
          state.duplicateConfirmedChapeta = '';
        }
        refreshDuplicateWarningDOM();
      });
    }

    const razaSel = outlet.querySelector('#select-animal-raza');
    const wrapOtra = outlet.querySelector('#wrap-raza-otra');
    if (razaSel && wrapOtra) {
      razaSel.addEventListener('change', () => {
        state.formDraft.razaPreset = razaSel.value;
        wrapOtra.hidden = razaSel.value !== 'Otra';
        if (razaSel.value === 'Otra') {
          const otraInput = outlet.querySelector('#input-animal-raza-otra');
          if (otraInput) otraInput.focus();
        }
      });
    }

    const nacInput = outlet.querySelector('#input-animal-nacimiento');
    const agePreview = outlet.querySelector('#animal-age-preview');
    if (nacInput && agePreview) {
      nacInput.addEventListener('change', () => {
        state.formDraft.fecha_nacimiento = nacInput.value;
        const txt = calculateApproxAge(nacInput.value, false);
        agePreview.innerHTML = txt
          ? `Edad aproximada: <strong>${esc(txt)}</strong>`
          : 'Si la ingresa, se calcula automáticamente la edad en meses o años.';
      });
    }

    const madreSel = outlet.querySelector('#select-animal-madre');
    const madreLibre = outlet.querySelector('#input-animal-madre-libre');
    if (madreSel && madreLibre) {
      madreSel.addEventListener('change', () => {
        const id = madreSel.value;
        state.formDraft.madre_id = id;
        if (id && state.animalsById.has(id)) {
          const m = state.animalsById.get(id);
          const desc = `#${m.chapeta}${m.nombre ? ` ${m.nombre}` : ''}`;
          madreLibre.value = desc;
          state.formDraft.madre = desc;
        }
      });
      madreLibre.addEventListener('input', () => {
        state.formDraft.madre = madreLibre.value;
        state.formDraft.madre_id = '';
        madreSel.value = '';
      });
    }

    const padreSel = outlet.querySelector('#select-animal-padre');
    const padreLibre = outlet.querySelector('#input-animal-padre-libre');
    if (padreSel && padreLibre) {
      padreSel.addEventListener('change', () => {
        const id = padreSel.value;
        state.formDraft.padre_id = id;
        if (id && state.animalsById.has(id)) {
          const p = state.animalsById.get(id);
          const desc = `#${p.chapeta}${p.nombre ? ` ${p.nombre}` : ''}`;
          padreLibre.value = desc;
          state.formDraft.padre = desc;
        }
      });
      padreLibre.addEventListener('input', () => {
        state.formDraft.padre = padreLibre.value;
        state.formDraft.padre_id = '';
        padreSel.value = '';
      });
    }

    setOutletHandlers(outlet, (e) => {
      const sexBtn = e.target.closest('[data-select-sex]');
      if (sexBtn) {
        syncDraftFromFormDOM();
        const nextSex = sexBtn.getAttribute('data-select-sex') === 'Macho' ? 'Macho' : 'Hembra';
        state.formDraft.sexo = nextSex;
        const allowed = CATEGORIES_BY_SEX[nextSex];
        if (!allowed.includes(state.formDraft.categoria)) {
          state.formDraft.categoria = allowed[0];
        }
        host.rerenderCurrentView(false);
        return;
      }

      const catBtn = e.target.closest('[data-select-cat]');
      if (catBtn) {
        syncDraftFromFormDOM();
        state.formDraft.categoria = catBtn.getAttribute('data-select-cat');
        outlet.querySelectorAll('[data-select-cat]').forEach((el) => {
          const active = el.getAttribute('data-select-cat') === state.formDraft.categoria;
          el.classList.toggle('is-active', active);
          el.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        return;
      }

      const removeBtn = e.target.closest('[data-remove-slot]');
      if (removeBtn) {
        const slotNum = Number(removeBtn.getAttribute('data-remove-slot'));
        const prev = state.pendingPhotoSlots[slotNum];
        revokePendingSlotPreview(prev);
        if (prev && prev.existingId) {
          state.pendingPhotoSlots[slotNum] = { status: 'removed', existingId: prev.existingId };
        } else {
          state.pendingPhotoSlots[slotNum] = null;
        }
        if (!updatePhotoSlotDOM(slotNum)) {
          syncDraftFromFormDOM();
          host.rerenderCurrentView(false);
        }
        return;
      }

      const previewBtn = e.target.closest('[data-preview-slot]');
      if (previewBtn) {
        const slotNum = Number(previewBtn.getAttribute('data-preview-slot'));
        const items = [];
        let startIdx = 0;
        [1, 2, 3].forEach((n) => {
          const s = state.pendingPhotoSlots[n];
          const url = getSlotPreviewUrl(s);
          if (s && s.status !== 'removed' && url) {
            if (n === slotNum) startIdx = items.length;
            items.push({
              url,
              label: `Vista previa · Foto ${n}`,
              size_bytes: s.size_bytes,
              mime: s.mime
            });
          }
        });
        if (items.length > 0) openLightbox(items, startIdx, previewBtn);
        return;
      }

      if (e.target.closest('#btn-confirm-dup-save')) {
        if (state.isSavingAnimal) return;
        syncDraftFromFormDOM();
        state.duplicateConfirmedChapeta = DB.normalizeChapeta(state.formDraft.chapeta);
        handleSaveAnimalForm(new Event('submit', { cancelable: true }));
        return;
      }

      if (e.target.closest('#btn-cancel-dup-save')) {
        const box = document.getElementById('dup-confirm-box');
        if (box) box.hidden = true;
        const cEl = document.getElementById('input-animal-chapeta');
        if (cEl) cEl.focus();
        return;
      }

      if (e.target.closest('[data-action="cancel-edit"]')) {
        const doCancel = () => {
          const returnId = state.editingAnimalId;
          const returnView = state.fichaReturnView || 'hato-lista';
          const navOpts = { replace: true, skipDirtyCheck: true };
          discardFormChanges();
          if (returnId) {
            setSelectedAnimalId(returnId, returnView);
            host.navigateBackOrTo('hato-ficha', { animalId: returnId, returnView }, navOpts);
          } else {
            host.navigateBackOrTo('hato-lista', {}, navOpts);
          }
        };

        if (isFormDirty() && typeof host.openConfirmModal === 'function') {
          host.openConfirmModal({
            pushHistory: true,
            unwindBeforeLeave: true,
            message: 'Tienes cambios sin guardar. ¿Quieres salir y descartarlos?',
            stayLabel: 'Seguir editando',
            leaveLabel: 'Salir sin guardar',
            onLeave: doCancel
          });
        } else {
          doCancel();
        }
      }
    }, (e) => {
      const input = e.target.closest('input[data-photo-slot]');
      if (!input) return;
      const slotNum = Number(input.getAttribute('data-photo-slot'));
      const file = input.files && input.files[0] ? input.files[0] : null;
      input.value = '';
      if (file && slotNum >= 1 && slotNum <= 3) {
        handlePhotoSelected(slotNum, file);
      }
    });
  }

  function bindFichaInlineForms(outlet) {
    const loteForm = outlet.querySelector('#ficha-lote-form');
    if (loteForm) {
      loteForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const animal = state.animalsById.get(state.selectedAnimalId);
        const sel = loteForm.querySelector('#ficha-select-lote');
        if (!animal || !sel) return;
        try {
          const clean = Object.assign({}, animal, { lote: sel.value.trim(), deleted: false });
          delete clean._searchText;
          const saved = await DB.put('animales', clean);
          upsertAnimalInMemory(saved);
          state.fichaInlinePanel = null;
          state.fichaNotice = saved.lote ? `Lote actualizado a "${saved.lote}".` : 'Animal dejado sin lote asignado.';
          host.rerenderCurrentView(false);
          host.showToast('Lote actualizado.');
        } catch (err) {
          host.reportError(err, 'Error cambiando lote del animal');
        }
      });
    }

    const bajaForm = outlet.querySelector('#ficha-baja-form');
    if (bajaForm) {
      bajaForm.addEventListener('submit', (e) => {
        e.preventDefault();
        submitBajaForm(bajaForm, 'ficha');
      });
    }

    if (state.fichaTab === 'ciclo' && global.CG_REPRODUCCION && typeof global.CG_REPRODUCCION.bindAnimalCicloEvents === 'function') {
      const panel = outlet.querySelector('#ficha-tab-panel');
      const animal = state.selectedAnimalId ? state.animalsById.get(state.selectedAnimalId) : null;
      if (panel && animal) {
        global.CG_REPRODUCCION.bindAnimalCicloEvents(panel, animal);
      }
    } else if (state.fichaTab === 'peso' && global.CG_PESAJES && typeof global.CG_PESAJES.bindAnimalPesoEvents === 'function') {
      const panel = outlet.querySelector('#ficha-tab-panel');
      const animal = state.selectedAnimalId ? state.animalsById.get(state.selectedAnimalId) : null;
      if (panel && animal) {
        global.CG_PESAJES.bindAnimalPesoEvents(panel, animal);
      }
    } else if (state.fichaTab === 'sanidad' && global.CG_SANIDAD && typeof global.CG_SANIDAD.bindAnimalSanidadEvents === 'function') {
      const panel = outlet.querySelector('#ficha-tab-panel');
      const animal = state.selectedAnimalId ? state.animalsById.get(state.selectedAnimalId) : null;
      if (panel && animal) {
        global.CG_SANIDAD.bindAnimalSanidadEvents(panel, animal);
      }
    }
  }

  function hasFichaSubtabsUnsavedChanges() {
    if (
      global.CG_REPRODUCCION &&
      typeof global.CG_REPRODUCCION.hasCalfModalUnsavedChanges === 'function' &&
      global.CG_REPRODUCCION.hasCalfModalUnsavedChanges()
    ) {
      return true;
    }
    if (
      global.CG_REPRODUCCION &&
      typeof global.CG_REPRODUCCION.hasFichaUnsavedChanges === 'function' &&
      global.CG_REPRODUCCION.hasFichaUnsavedChanges()
    ) {
      return true;
    }
    if (
      global.CG_PESAJES &&
      typeof global.CG_PESAJES.hasFichaUnsavedChanges === 'function' &&
      global.CG_PESAJES.hasFichaUnsavedChanges()
    ) {
      return true;
    }
    if (
      global.CG_SANIDAD &&
      typeof global.CG_SANIDAD.hasFichaUnsavedChanges === 'function' &&
      global.CG_SANIDAD.hasFichaUnsavedChanges()
    ) {
      return true;
    }
    return false;
  }

  function resetFichaSubtabsState() {
    if (global.CG_REPRODUCCION && typeof global.CG_REPRODUCCION.discardCalfModalChanges === 'function') {
      global.CG_REPRODUCCION.discardCalfModalChanges();
    }
    if (global.CG_REPRODUCCION && typeof global.CG_REPRODUCCION.resetFichaState === 'function') {
      global.CG_REPRODUCCION.resetFichaState();
    }
    if (global.CG_PESAJES && typeof global.CG_PESAJES.resetFichaState === 'function') {
      global.CG_PESAJES.resetFichaState();
    }
    if (global.CG_SANIDAD && typeof global.CG_SANIDAD.resetFichaState === 'function') {
      global.CG_SANIDAD.resetFichaState();
    }
  }

  function bindFichaEvents(outlet) {
    bindFichaInlineForms(outlet);

    setOutletHandlers(outlet, async (e) => {
      if (e.target.closest('[data-action="back-from-ficha"]')) {
        host.navigateBackOrTo(state.fichaReturnView || 'hato-lista', {}, { preferHistoryBack: true });
        return;
      }

      if (e.target.closest('[data-action="edit-ficha"]')) {
        const targetAnimalId = state.selectedAnimalId;
        const openEditView = async () => {
          resetFichaSubtabsState();
          const ok = await prepareEditMode(targetAnimalId);
          if (ok) {
            host.navigateToView('hato-nuevo', { keepEditing: true });
          }
        };

        if (hasFichaSubtabsUnsavedChanges()) {
          if (typeof host.openConfirmModal === 'function') {
            host.openConfirmModal({
              pushHistory: true,
              unwindBeforeLeave: true,
              title: 'Cambios sin guardar',
              message: 'Tiene cambios sin guardar en esta ficha. ¿Desea descartarlos y editar el animal?',
              stayLabel: 'Seguir editando',
              leaveLabel: 'Descartar y editar',
              onLeave: () => {
                openEditView().catch((err) => host.reportError(err, 'Error abriendo edición del animal'));
              }
            });
            return;
          }
        }

        await openEditView();
        return;
      }

      if (e.target.closest('[data-action="retry-ficha-photos"]')) {
        const targetId = state.selectedAnimalId;
        if (!targetId || state.fichaPhotosLoading) return;
        state.fichaPhotosLoaded = false;
        state.fichaPhotosError = false;
        state.fichaPhotosErrorMsg = '';
        const reqToken = fichaPhotosRequestSeq + 1;
        await loadFichaPhotos(targetId);
        if (
          fichaPhotosRequestSeq === reqToken &&
          state.activeView === 'hato-ficha' &&
          state.selectedAnimalId === targetId
        ) {
          host.rerenderCurrentView(false);
        }
        return;
      }

      if (e.target.closest('[data-action="toggle-lote-panel"]')) {
        state.fichaInlinePanel = state.fichaInlinePanel === 'cambiar-lote' ? null : 'cambiar-lote';
        state.fichaNotice = '';
        host.rerenderCurrentView(false);
        return;
      }

      if (e.target.closest('[data-action="toggle-baja-panel"]')) {
        state.fichaInlinePanel = state.fichaInlinePanel === 'baja' ? null : 'baja';
        state.fichaNotice = '';
        host.rerenderCurrentView(false);
        return;
      }

      if (e.target.closest('[data-action="close-inline-panel"]') || e.target.closest('[data-action="close-baja-panel"]')) {
        state.fichaInlinePanel = null;
        host.rerenderCurrentView(false);
        return;
      }

      if (e.target.closest('[data-action="reactivate-ficha"]')) {
        await reactivateAnimal(state.selectedAnimalId, 'ficha');
        return;
      }

      const tabBtn = e.target.closest('[data-ficha-tab]');
      if (tabBtn) {
        const nextTab = getValidFichaTab(tabBtn.getAttribute('data-ficha-tab'));
        if (state.fichaTab === nextTab) {
          return;
        }
        const prevTab = state.fichaTab;
        const applyFichaTabSwitch = () => {
          if (prevTab === 'peso' && global.CG_PESAJES && typeof global.CG_PESAJES.resetFichaState === 'function') {
            global.CG_PESAJES.resetFichaState();
          }
          if (prevTab === 'sanidad' && global.CG_SANIDAD && typeof global.CG_SANIDAD.resetFichaState === 'function') {
            global.CG_SANIDAD.resetFichaState();
          }
          state.fichaTab = nextTab;
          state.fichaInlinePanel = null;

          outlet.querySelectorAll('.ficha-tab[data-ficha-tab]').forEach((btn) => {
            const isMatch = btn.getAttribute('data-ficha-tab') === nextTab;
            btn.classList.toggle('is-active', isMatch);
            btn.setAttribute('aria-selected', isMatch ? 'true' : 'false');
          });

          const panel = outlet.querySelector('#ficha-tab-panel');
          const animal = state.selectedAnimalId ? state.animalsById.get(state.selectedAnimalId) : null;
          if (panel && animal) {
            const loadedPhotos = state.fichaPhotosAnimalId === animal.id ? state.fichaPhotos : [];
            panel.innerHTML = renderFichaTabPanelHTML(animal, loadedPhotos);
            bindFichaInlineForms(outlet);
          }

          if (typeof tabBtn.scrollIntoView === 'function') {
            tabBtn.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
          }
        };

        const hasPesoDirty = prevTab === 'peso' &&
          global.CG_PESAJES &&
          typeof global.CG_PESAJES.hasFichaUnsavedChanges === 'function' &&
          global.CG_PESAJES.hasFichaUnsavedChanges();
        const hasSanidadDirty = prevTab === 'sanidad' &&
          global.CG_SANIDAD &&
          typeof global.CG_SANIDAD.hasFichaUnsavedChanges === 'function' &&
          global.CG_SANIDAD.hasFichaUnsavedChanges();

        if (hasPesoDirty || hasSanidadDirty) {
          host.openConfirmModal({
            pushHistory: true,
            unwindBeforeLeave: true,
            title: 'Cambios sin guardar',
            message: 'Tiene cambios sin guardar en esta pestaña. ¿Desea salir y descartarlos?',
            stayLabel: 'Seguir editando',
            leaveLabel: 'Descartar y cambiar',
            onLeave: applyFichaTabSwitch
          });
          return;
        }

        applyFichaTabSwitch();
        return;
      }

      const lbBtn = e.target.closest('[data-open-lightbox]');
      if (lbBtn) {
        const idx = Number(lbBtn.getAttribute('data-open-lightbox')) || 0;
        const animalId = state.selectedAnimalId;
        const animal = state.animalsById.get(animalId);
        if (animalId && !state.fichaPhotosError && (!state.fichaPhotosLoaded || state.fichaPhotosAnimalId !== animalId)) {
          await loadFichaPhotos(animalId);
          if (state.activeView !== 'hato-ficha' || state.selectedAnimalId !== animalId) {
            return;
          }
        }
        const photos = state.fichaPhotosAnimalId === animalId ? state.fichaPhotos : [];
        if (photos.length === 0) {
          const fallback = animalId ? state.primaryPhotoByAnimalId.get(animalId) : null;
          if (fallback) {
            openLightbox([{
              url: FOTOS.getOrCreateUrl(fallback, PHOTO_SCOPE_FICHA),
              label: `Chapeta #${animal ? animal.chapeta : ''} · Foto ${fallback.orden || 1}`,
              size_bytes: fallback.size_bytes,
              mime: fallback.mime
            }], 0, lbBtn);
          }
          return;
        }
        const lbItems = photos.map((p, i) => ({
          url: FOTOS.getOrCreateUrl(p, PHOTO_SCOPE_FICHA),
          label: `Chapeta #${animal ? animal.chapeta : ''} · Foto ${p.orden || (i + 1)} de ${photos.length}`,
          size_bytes: p.size_bytes,
          mime: p.mime
        }));
        openLightbox(lbItems, idx, lbBtn);
        return;
      }

      const gotoLoteBtn = e.target.closest('[data-goto-lote]');
      if (gotoLoteBtn) {
        applyLoteFilterAndOpenList(gotoLoteBtn.getAttribute('data-goto-lote'));
        return;
      }

      const openOther = e.target.closest('[data-open-ficha]');
      if (openOther) {
        const id = openOther.getAttribute('data-open-ficha');
        if (id) {
          setSelectedAnimalId(id, state.fichaReturnView);
          host.navigateToView('hato-ficha');
        }
      }
    }, null);
  }

  function bindBajasEvents(outlet) {
    const newBajaForm = outlet.querySelector('#bajas-baja-form');
    if (newBajaForm) {
      newBajaForm.addEventListener('submit', (e) => {
        e.preventDefault();
        submitBajaForm(newBajaForm, 'bajas');
      });
    }

    const searchInput = outlet.querySelector('#input-baja-search');
    const clearSearchBtn = outlet.querySelector('#btn-clear-baja-search');
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        state.bajaSearch = searchInput.value;
        if (clearSearchBtn) clearSearchBtn.hidden = !state.bajaSearch;
        if (bajaSearchDebounceTimer) clearTimeout(bajaSearchDebounceTimer);
        bajaSearchDebounceTimer = setTimeout(updateBajasResultsInPlace, 60);
      });
    }
    if (clearSearchBtn) {
      clearSearchBtn.addEventListener('click', () => {
        state.bajaSearch = '';
        if (searchInput) {
          searchInput.value = '';
          searchInput.focus();
        }
        clearSearchBtn.hidden = true;
        updateBajasResultsInPlace();
      });
    }

    const toggleBajaFiltersBtn = outlet.querySelector('#btn-toggle-bajas-filters');
    const bajaFiltersPanel = outlet.querySelector('#bajas-filters-panel');
    if (toggleBajaFiltersBtn && bajaFiltersPanel) {
      toggleBajaFiltersBtn.addEventListener('click', () => {
        state.bajasFiltersOpen = !state.bajasFiltersOpen;
        toggleBajaFiltersBtn.setAttribute('aria-expanded', state.bajasFiltersOpen ? 'true' : 'false');
        bajaFiltersPanel.hidden = !state.bajasFiltersOpen;
      });
    }

    const bajaSelect = outlet.querySelector('#select-baja-filter');
    if (bajaSelect) {
      bajaSelect.addEventListener('change', () => {
        state.bajaFilterType = bajaSelect.value || 'Todas';
        updateBajasResultsInPlace();
      });
    }

    setOutletHandlers(outlet, async (e) => {
      if (e.target.closest('#btn-toggle-new-baja')) {
        state.showNewBajaForm = !state.showNewBajaForm;
        state.bajaNotice = '';
        host.rerenderCurrentView(false);
        return;
      }

      if (e.target.closest('[data-action="clear-baja-filters"]')) {
        state.bajaSearch = '';
        state.bajaFilterType = 'Todas';
        host.rerenderCurrentView(false);
        return;
      }

      if (e.target.closest('[data-action="close-baja-panel"]')) {
        state.showNewBajaForm = false;
        host.rerenderCurrentView(false);
        return;
      }

      const openFichaBtn = e.target.closest('[data-open-ficha-baja]');
      if (openFichaBtn) {
        setSelectedAnimalId(openFichaBtn.getAttribute('data-open-ficha-baja'), 'hato-bajas');
        host.navigateToView('hato-ficha');
        return;
      }

      const askBtn = e.target.closest('[data-ask-reactivate]');
      if (askBtn) {
        state.confirmReactivateId = askBtn.getAttribute('data-ask-reactivate');
        host.rerenderCurrentView(false);
        return;
      }

      if (e.target.closest('[data-cancel-reactivate]')) {
        state.confirmReactivateId = null;
        host.rerenderCurrentView(false);
        return;
      }

      const confirmBtn = e.target.closest('[data-confirm-reactivate]');
      if (confirmBtn) {
        await reactivateAnimal(confirmBtn.getAttribute('data-confirm-reactivate'), 'bajas');
      }
    }, null);
  }

  function updateBulkSelectionUI() {
    const countEl = document.getElementById('bulk-selected-count');
    const applyBtn = document.getElementById('btn-bulk-apply-move');
    const n = state.bulkSelectedIds.size;
    if (countEl) countEl.textContent = `${n} seleccionado(s)`;
    if (applyBtn) {
      applyBtn.disabled = n === 0;
      applyBtn.textContent = `Mover ${n} animal(es) al lote elegido`;
    }
  }

  function bindLotesEvents(outlet) {
    const toggleNewLoteBtn = outlet.querySelector('#btn-toggle-new-lote');
    const newLotePanel = outlet.querySelector('#lotes-new-panel');
    if (toggleNewLoteBtn && newLotePanel) {
      toggleNewLoteBtn.addEventListener('click', () => {
        state.lotesNewPanelOpen = newLotePanel.hidden;
        if (!state.lotesNewPanelOpen) state.lotesError = '';
        toggleNewLoteBtn.setAttribute('aria-expanded', state.lotesNewPanelOpen ? 'true' : 'false');
        newLotePanel.hidden = !state.lotesNewPanelOpen;
        if (state.lotesNewPanelOpen) {
          const inp = outlet.querySelector('#input-new-lote-name');
          if (inp) inp.focus();
        }
      });
    }

    const newLoteForm = outlet.querySelector('#form-new-lote');
    if (newLoteForm) {
      newLoteForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        state.lotesError = '';
        state.lotesNotice = '';
        const input = outlet.querySelector('#input-new-lote-name');
        const newName = input ? input.value.trim() : '';
        if (!newName) {
          state.lotesError = 'Escriba un nombre para el nuevo lote.';
          state.lotesNewPanelOpen = true;
          host.rerenderCurrentView(false);
          return;
        }
        const exists = state.lotes.some((l) => normalizeSearchText(l) === normalizeSearchText(newName));
        if (exists) {
          state.lotesError = `Ya existe un lote con el nombre "${newName}".`;
          state.lotesNewPanelOpen = true;
          host.rerenderCurrentView(false);
          return;
        }
        try {
          const updated = state.lotes.concat([newName]);
          await DB.setConfigValue('lotes', updated);
          await reloadFromDB({ includePhotos: false });
          await host.refreshStats();
          state.lotesNewPanelOpen = false;
          state.lotesNotice = `Lote "${newName}" creado.`;
          host.rerenderCurrentView(false);
          host.showToast(`Lote "${newName}" agregado.`);
        } catch (err) {
          host.reportError(err, 'Error creando lote');
        }
      });
    }

    const renameForm = outlet.querySelector('.lote-rename-form');
    if (renameForm) {
      renameForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        state.lotesError = '';
        state.lotesNotice = '';
        const oldName = renameForm.getAttribute('data-rename-old') || '';
        const input = renameForm.querySelector('#input-rename-lote');
        const newName = input ? input.value.trim() : '';
        if (!newName) {
          state.lotesError = 'El nuevo nombre del lote no puede estar vacío.';
          host.rerenderCurrentView(false);
          return;
        }
        if (newName === oldName) {
          state.renamingLote = null;
          host.rerenderCurrentView(false);
          return;
        }
        const dup = state.lotes.some((l) => (
          l !== oldName && normalizeSearchText(l) === normalizeSearchText(newName)
        ));
        if (dup) {
          state.lotesError = `Ya existe otro lote llamado "${newName}".`;
          host.rerenderCurrentView(false);
          return;
        }
        try {
          const updatedLotes = state.lotes.map((l) => (l === oldName ? newName : l));
          const affectedAnimals = state.animals
            .filter((a) => (a.lote || '').trim() === oldName)
            .map((a) => {
              const clean = Object.assign({}, a, { lote: newName, deleted: false });
              delete clean._searchText;
              return clean;
            });

          await DB.setConfigValue('lotes', updatedLotes);
          if (affectedAnimals.length > 0) {
            await DB.putMany('animales', affectedAnimals);
          }

          if (state.filterLote === oldName) state.filterLote = newName;
          state.renamingLote = null;
          await reloadFromDB({ includePhotos: false });
          await host.refreshStats();
          state.lotesNotice = `Lote "${oldName}" renombrado a "${newName}" (${affectedAnimals.length} animal(es) actualizado(s)).`;
          host.rerenderCurrentView(false);
          host.showToast(`Lote renombrado a "${newName}".`);
        } catch (err) {
          host.reportError(err, 'Error renombrando lote');
        }
      });
    }

    const bulkSource = outlet.querySelector('#bulk-source-lote');
    if (bulkSource) {
      bulkSource.addEventListener('change', () => {
        state.bulkSourceLote = bulkSource.value;
        const wrap = document.getElementById('bulk-animals-list');
        if (wrap) wrap.innerHTML = renderBulkListInner();
      });
    }

    const bulkDest = outlet.querySelector('#bulk-dest-lote');
    if (bulkDest) {
      bulkDest.addEventListener('change', () => {
        state.bulkDestLote = bulkDest.value;
      });
    }

    const bulkSearch = outlet.querySelector('#input-bulk-search');
    const clearBulkSearch = outlet.querySelector('#btn-clear-bulk-search');
    if (bulkSearch) {
      bulkSearch.addEventListener('input', () => {
        state.bulkSearch = bulkSearch.value;
        if (clearBulkSearch) clearBulkSearch.hidden = !state.bulkSearch;
        if (bulkSearchDebounceTimer) clearTimeout(bulkSearchDebounceTimer);
        bulkSearchDebounceTimer = setTimeout(() => {
          const wrap = document.getElementById('bulk-animals-list');
          if (wrap) wrap.innerHTML = renderBulkListInner();
        }, 60);
      });
    }
    if (clearBulkSearch) {
      clearBulkSearch.addEventListener('click', () => {
        state.bulkSearch = '';
        if (bulkSearch) {
          bulkSearch.value = '';
          bulkSearch.focus();
        }
        clearBulkSearch.hidden = true;
        const wrap = document.getElementById('bulk-animals-list');
        if (wrap) wrap.innerHTML = renderBulkListInner();
      });
    }

    setOutletHandlers(outlet, async (e) => {
      if (e.target.closest('#btn-toggle-bulk-mode')) {
        state.bulkMoveMode = !state.bulkMoveMode;
        state.lotesError = '';
        state.lotesNotice = '';
        if (state.bulkMoveMode && !state.bulkDestLote) {
          state.bulkDestLote = state.lotes[0] || '';
        }
        host.rerenderCurrentView(false);
        return;
      }

      const openLoteBtn = e.target.closest('[data-open-lote]');
      if (openLoteBtn) {
        applyLoteFilterAndOpenList(openLoteBtn.getAttribute('data-open-lote'));
        return;
      }

      const renameBtn = e.target.closest('[data-start-rename]');
      if (renameBtn) {
        state.renamingLote = renameBtn.getAttribute('data-start-rename');
        state.lotesError = '';
        state.lotesNotice = '';
        host.rerenderCurrentView(false);
        const inp = document.getElementById('input-rename-lote');
        if (inp) inp.focus();
        return;
      }

      if (e.target.closest('[data-cancel-rename]')) {
        state.renamingLote = null;
        host.rerenderCurrentView(false);
        return;
      }

      const adoptBtn = e.target.closest('[data-adopt-lote]');
      if (adoptBtn) {
        const name = adoptBtn.getAttribute('data-adopt-lote');
        if (name && !state.lotes.includes(name)) {
          try {
            await DB.setConfigValue('lotes', state.lotes.concat([name]));
            await reloadFromDB({ includePhotos: false });
            await host.refreshStats();
            state.lotesNotice = `Lote "${name}" agregado a la lista.`;
            host.rerenderCurrentView(false);
          } catch (err) {
            host.reportError(err, 'Error adoptando lote');
          }
        }
        return;
      }

      const deleteBtn = e.target.closest('[data-delete-lote]');
      if (deleteBtn) {
        const name = deleteBtn.getAttribute('data-delete-lote');
        const { counts } = getActiveCountsByLote();
        if ((counts.get(name) || 0) > 0) {
          state.lotesError = `No se puede eliminar "${name}" porque tiene animales activos.`;
          host.rerenderCurrentView(false);
          return;
        }
        try {
          const next = state.lotes.filter((l) => l !== name);
          await DB.setConfigValue('lotes', next);
          if (state.filterLote === name) state.filterLote = 'Todos';
          await reloadFromDB({ includePhotos: false });
          await host.refreshStats();
          state.lotesNotice = `Lote vacío "${name}" eliminado.`;
          host.rerenderCurrentView(false);
          host.showToast(`Lote "${name}" eliminado.`);
        } catch (err) {
          host.reportError(err, 'Error eliminando lote');
        }
        return;
      }

      if (e.target.closest('#btn-bulk-select-all')) {
        getBulkFilteredAnimals().forEach((a) => state.bulkSelectedIds.add(a.id));
        const wrap = document.getElementById('bulk-animals-list');
        if (wrap) wrap.innerHTML = renderBulkListInner();
        updateBulkSelectionUI();
        return;
      }

      if (e.target.closest('#btn-bulk-clear-all')) {
        state.bulkSelectedIds.clear();
        const wrap = document.getElementById('bulk-animals-list');
        if (wrap) wrap.innerHTML = renderBulkListInner();
        updateBulkSelectionUI();
        return;
      }

      if (e.target.closest('#btn-bulk-apply-move')) {
        if (state.bulkSelectedIds.size === 0) return;
        const destEl = document.getElementById('bulk-dest-lote');
        const dest = destEl ? destEl.value.trim() : '';
        const updates = [];
        state.bulkSelectedIds.forEach((id) => {
          const a = state.animalsById.get(id);
          if (a && a.estado === 'Activo') {
            const clean = Object.assign({}, a, { lote: dest, deleted: false });
            delete clean._searchText;
            updates.push(clean);
          }
        });
        if (updates.length === 0) return;

        try {
          await DB.putMany('animales', updates);
          state.bulkSelectedIds.clear();
          await reloadFromDB({ includePhotos: false });
          await host.refreshStats();
          const destLabel = dest || 'Sin lote asignado';
          state.lotesNotice = `${updates.length} animal(es) movido(s) a "${destLabel}".`;
          state.bulkMoveMode = false;
          host.rerenderCurrentView(true);
          host.showToast(`${updates.length} animales movidos a ${destLabel}.`);
        } catch (err) {
          host.reportError(err, 'Error moviendo lote masivo');
        }
      }
    }, (e) => {
      const cb = e.target.closest('input[data-bulk-id]');
      if (!cb) return;
      const id = cb.getAttribute('data-bulk-id');
      if (cb.checked) {
        state.bulkSelectedIds.add(id);
      } else {
        state.bulkSelectedIds.delete(id);
      }
      const row = cb.closest('.bulk-row');
      if (row) row.classList.toggle('is-selected', cb.checked);
      updateBulkSelectionUI();
    });
  }

  function ensureOutletDelegation(outlet) {
    if (delegatedOutletEl === outlet) return;
    delegatedOutletEl = outlet;
    outlet.addEventListener('click', (e) => {
      if (typeof activeOutletClick === 'function') {
        activeOutletClick(e);
      }
    });
    outlet.addEventListener('change', (e) => {
      if (typeof activeOutletChange === 'function') {
        activeOutletChange(e);
      }
    });
  }

  function setOutletHandlers(outlet, onClick, onChange) {
    ensureOutletDelegation(outlet);
    activeOutletClick = typeof onClick === 'function' ? onClick : null;
    activeOutletChange = typeof onChange === 'function' ? onChange : null;
  }

  function resetOutletListeners() {
    activeOutletClick = null;
    activeOutletChange = null;
    if (searchDebounceTimer) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
    if (bajaSearchDebounceTimer) {
      clearTimeout(bajaSearchDebounceTimer);
      bajaSearchDebounceTimer = null;
    }
    if (bulkSearchDebounceTimer) {
      clearTimeout(bulkSearchDebounceTimer);
      bulkSearchDebounceTimer = null;
    }
    disconnectListObserver();
  }

  function match(viewName) {
    return typeof viewName === 'string' && viewName.startsWith('hato-');
  }

  function teardown(_nextViewName) {
    resetOutletListeners();
    if (isLightboxOpen()) {
      closeLightbox({ fromPopState: true });
    }
    if (global.CG_REPRODUCCION && typeof global.CG_REPRODUCCION.closeCalfModal === 'function') {
      global.CG_REPRODUCCION.closeCalfModal({ silent: true, fromPopState: true });
    }
    if (global.CG_PESAJES && typeof global.CG_PESAJES.resetFichaState === 'function') {
      global.CG_PESAJES.resetFichaState();
    }
    if (global.CG_SANIDAD && typeof global.CG_SANIDAD.resetFichaState === 'function') {
      global.CG_SANIDAD.resetFichaState();
    }
    state.activeView = null;
    releaseFichaPhotos();
    FOTOS.revokeAll();
  }

  function hasUnsavedChanges() {
    if (
      global.CG_REPRODUCCION &&
      typeof global.CG_REPRODUCCION.hasCalfModalUnsavedChanges === 'function' &&
      global.CG_REPRODUCCION.hasCalfModalUnsavedChanges()
    ) {
      return true;
    }
    if (state.activeView === 'hato-ficha') {
      if (
        global.CG_PESAJES &&
        typeof global.CG_PESAJES.hasFichaUnsavedChanges === 'function' &&
        global.CG_PESAJES.hasFichaUnsavedChanges()
      ) {
        return true;
      }
      if (
        global.CG_SANIDAD &&
        typeof global.CG_SANIDAD.hasFichaUnsavedChanges === 'function' &&
        global.CG_SANIDAD.hasFichaUnsavedChanges()
      ) {
        return true;
      }
    }
    return Boolean(state.activeView === 'hato-nuevo' && isFormDirty());
  }

  function discardAllUnsavedChanges() {
    if (global.CG_REPRODUCCION && typeof global.CG_REPRODUCCION.discardCalfModalChanges === 'function') {
      global.CG_REPRODUCCION.discardCalfModalChanges();
    }
    if (global.CG_PESAJES && typeof global.CG_PESAJES.discardFichaUnsavedChanges === 'function') {
      global.CG_PESAJES.discardFichaUnsavedChanges();
    }
    if (global.CG_SANIDAD && typeof global.CG_SANIDAD.discardFichaUnsavedChanges === 'function') {
      global.CG_SANIDAD.discardFichaUnsavedChanges();
    }
    discardFormChanges();
  }

  function onBeforeEnter(viewName, _params, options = {}) {
    if (viewName === 'hato-nuevo' && !(options && options.keepEditing)) {
      prepareCreateMode();
    }
  }

  function bindViewEvents(viewName, _params, outletArg) {
    const outlet = outletArg || (typeof document !== 'undefined' ? document.getElementById('view-outlet') : null);
    if (!outlet) return;
    resetOutletListeners();
    if (viewName === 'hato-lista') {
      bindListaEvents(outlet);
    } else if (viewName === 'hato-nuevo') {
      bindNuevoEvents(outlet);
    } else if (viewName === 'hato-ficha') {
      bindFichaEvents(outlet);
    } else if (viewName === 'hato-bajas') {
      bindBajasEvents(outlet);
    } else if (viewName === 'hato-lotes') {
      bindLotesEvents(outlet);
    }
  }

  global.CG_HATO = Object.freeze({
    id: 'hato',
    match,
    renderView,
    bindViewEvents,
    teardown,
    hasUnsavedChanges,
    discardUnsavedChanges: discardAllUnsavedChanges,
    onBeforeEnter,
    onAfterDataSync: reloadFromDB,
    bootstrap: ensureSeededAndLoaded,
    DEFAULT_LOTES,
    BREED_OPTIONS,
    CATEGORIES_BY_SEX,
    init,
    ensureSeededAndLoaded,
    reloadFromDB,
    invalidateCache,
    prepareCreateMode,
    prepareEditMode,
    setSelectedAnimalId,
    getSelectedAnimalId,
    getFichaReturnView,
    setFichaTab: (tabId) => { state.fichaTab = getValidFichaTab(tabId); },
    getAnimals: () => state.animals.slice(),
    getAnimalById: (id) => state.animalsById.get(id) || null,
    getEffectiveLotes,
    getUltimoHierro: () => state.ultimoHierro,
    getEditingAnimalId,
    hasFormDraft,
    isFormDirty,
    discardFormChanges,
    getHerdSummary,
    applyCategoriaFilterAndOpenList,
    clearOutletHandlers: teardown,
    isLightboxOpen,
    closeLightbox
  });
})(window);
