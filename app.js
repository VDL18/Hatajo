/**
 * Control Ganadero — Aplicación Principal (Fase 1)
 * Arquitectura modular, navegación de campo, estado offline, configuración y motor UI de respaldos/fusión.
 * Cero dependencias externas · ES6+ estándar · Rutas estrictamente relativas
 */
(function () {
  'use strict';

  const DB = window.CG_DB;
  if (!DB) {
    throw new Error('El módulo de base de datos (CG_DB) no está disponible.');
  }

  /**
   * Catálogo completo de los 5 módulos y sus 20 vistas.
   */
  const MODULES = Object.freeze({
    inicio: {
      id: 'inicio',
      label: 'Inicio (Corral hoy)',
      shortLabel: 'Inicio',
      defaultView: 'inicio-alertas',
      views: ['inicio-alertas', 'inicio-partos', 'inicio-iatf', 'inicio-retiros']
    },
    hato: {
      id: 'hato',
      label: 'Hato (Inventario)',
      shortLabel: 'Hato',
      defaultView: 'hato-lista',
      views: ['hato-lista', 'hato-nuevo', 'hato-bajas', 'hato-lotes']
    },
    repro: {
      id: 'repro',
      label: 'Reproducción e IA',
      shortLabel: 'Reproducción',
      defaultView: 'repro-agenda',
      views: ['repro-agenda', 'repro-celos', 'repro-palpaciones', 'repro-termo', 'repro-iatf']
    },
    manejo: {
      id: 'manejo',
      label: 'Manejo y Sanidad',
      shortLabel: 'Manejo',
      defaultView: 'manejo-pesajes',
      views: ['manejo-pesajes', 'manejo-sanidad', 'manejo-potreros']
    },
    reportes: {
      id: 'reportes',
      label: 'Reportes y Datos',
      shortLabel: 'Reportes',
      defaultView: 'reportes-copias',
      views: ['reportes-ica', 'reportes-prenez', 'reportes-copias', 'reportes-fusionar']
    }
  });

  const VIEWS = Object.freeze({
    // 1. Inicio (Corral hoy)
    'inicio-alertas': {
      module: 'inicio',
      title: 'Alertas del día',
      shortTitle: 'Alertas del día',
      phase: 5,
      stores: ['animales', 'reproduccion', 'manejo_sanidad'],
      summary: 'Pendientes del día en manga y corral: partos cercanos, protocolos y tratamientos activos.'
    },
    'inicio-partos': {
      module: 'inicio',
      title: 'Próximos partos',
      shortTitle: 'Próximos partos',
      phase: 3,
      stores: ['reproduccion', 'animales'],
      summary: 'Fechas estimadas de parto según servicios y preñeces confirmadas.'
    },
    'inicio-iatf': {
      module: 'inicio',
      title: 'Tareas IATF',
      shortTitle: 'Tareas IATF',
      phase: 3,
      stores: ['reproduccion'],
      summary: 'Agenda diaria de implantes, retiros, hormonas e inseminación a tiempo fijo.'
    },
    'inicio-retiros': {
      module: 'inicio',
      title: 'Retiros sanitarios',
      shortTitle: 'Retiros sanitarios',
      functional: true,
      stores: ['manejo_sanidad']
    },

    // 2. Hato (Inventario)
    'hato-lista': {
      module: 'hato',
      title: 'Lista y buscador',
      shortTitle: 'Lista y buscador',
      phase: 2,
      functional: true,
      stores: ['animales', 'fotos', 'config']
    },
    'hato-nuevo': {
      module: 'hato',
      title: 'Nuevo animal',
      shortTitle: 'Nuevo animal',
      phase: 2,
      functional: true,
      isForm: true,
      rememberAs: 'hato-lista',
      stores: ['animales', 'fotos', 'config']
    },
    'hato-ficha': {
      module: 'hato',
      title: 'Ficha del animal',
      shortTitle: 'Ficha',
      phase: 2,
      functional: true,
      hideSubnav: true,
      mainClass: 'main-container--ficha',
      subnavLabel: 'Ficha del animal',
      rememberAs: 'hato-lista',
      stores: ['animales', 'fotos', 'config']
    },
    'hato-bajas': {
      module: 'hato',
      title: 'Bajas/Ventas',
      shortTitle: 'Bajas/Ventas',
      phase: 2,
      functional: true,
      stores: ['animales']
    },
    'hato-lotes': {
      module: 'hato',
      title: 'Grupos y lotes',
      shortTitle: 'Grupos y lotes',
      phase: 2,
      functional: true,
      stores: ['animales', 'config']
    },

    // 3. Reproducción e IA
    'repro-agenda': {
      module: 'repro',
      title: 'Agenda reproductiva',
      shortTitle: 'Agenda',
      functional: true,
      hideSubnav: true,
      stores: ['reproduccion', 'animales', 'termo_semen', 'config']
    },
    'repro-celos': {
      module: 'repro',
      title: 'Servicios e IA',
      shortTitle: 'Servicios e IA',
      functional: true,
      hideSubnav: true,
      stores: ['reproduccion', 'termo_semen', 'animales', 'config']
    },
    'repro-iatf': {
      module: 'repro',
      title: 'Protocolos IATF',
      shortTitle: 'Protocolos IATF',
      phase: 3,
      stores: ['reproduccion', 'termo_semen'],
      summary: 'Programación por lote de sincronización e inseminación a tiempo fijo.'
    },
    'repro-termo': {
      module: 'repro',
      title: 'Termo y pajillas',
      shortTitle: 'Termo',
      functional: true,
      hideSubnav: true,
      stores: ['termo_semen', 'config']
    },
    'repro-palpaciones': {
      module: 'repro',
      title: 'Palpación y Partos',
      shortTitle: 'Palpación y Partos',
      functional: true,
      hideSubnav: true,
      stores: ['reproduccion', 'animales', 'config']
    },

    // 4. Manejo y Sanidad
    'manejo-pesajes': {
      module: 'manejo',
      title: 'Pesajes y GDP',
      shortTitle: 'Pesajes y GDP',
      functional: true,
      stores: ['pesajes', 'animales']
    },
    'manejo-sanidad': {
      module: 'manejo',
      title: 'Sanidad y Manejo',
      shortTitle: 'Sanidad',
      functional: true,
      stores: ['manejo_sanidad', 'animales']
    },
    'manejo-lotes': {
      module: 'manejo',
      title: 'Eventos por lote',
      shortTitle: 'Eventos por lote',
      functional: true,
      stores: ['manejo_sanidad', 'animales']
    },
    'manejo-calendario': {
      module: 'manejo',
      title: 'Calendario sanitario',
      shortTitle: 'Calendario sanitario',
      functional: true,
      stores: ['manejo_sanidad']
    },
    'manejo-potreros': {
      module: 'manejo',
      title: 'Rotación de potreros',
      shortTitle: 'Potreros',
      functional: true,
      stores: ['potreros', 'animales', 'config']
    },

    // 5. Reportes y Datos
    'reportes-ica': {
      module: 'reportes',
      title: 'Informes',
      shortTitle: 'Informes',
      functional: true,
      stores: ['animales', 'reproduccion', 'fotos', 'config']
    },
    'reportes-prenez': {
      module: 'reportes',
      title: 'Estadísticas de preñez',
      shortTitle: 'Estadísticas preñez',
      phase: 5,
      stores: ['reproduccion', 'animales', 'termo_semen'],
      summary: 'Tasas de preñez por toro, inseminador y protocolo usado en la finca.'
    },
    'reportes-copias': {
      module: 'reportes',
      title: 'Copias de seguridad',
      shortTitle: 'Copias seguridad',
      phase: 1,
      functional: true
    },
    'reportes-fusionar': {
      module: 'reportes',
      title: 'Fusionar 2º teléfono',
      shortTitle: 'Fusionar 2º tel.',
      phase: 1,
      functional: true
    }
  });

  const THEME_STORAGE_KEY = 'control_ganadero_theme';

  const THEMES = Object.freeze([
    {
      id: 'pradera',
      name: 'Pradera',
      desc: 'Claro verde campo',
      themeColor: '#175434'
    },
    {
      id: 'tierra',
      name: 'Tierra',
      desc: 'Arena y terracota',
      themeColor: '#7A3E1D'
    },
    {
      id: 'azul',
      name: 'Azul',
      desc: 'Gris azulado sobrio',
      themeColor: '#1B4965'
    },
    {
      id: 'oscuro',
      name: 'Oscuro',
      desc: 'Carbón nocturno',
      themeColor: '#1C5F3B'
    }
  ]);

  const THEME_BY_ID = Object.freeze(
    THEMES.reduce((acc, t) => {
      acc[t.id] = t;
      return acc;
    }, {})
  );

  const state = {
    currentView: 'inicio-alertas',
    currentParams: {},
    lastViewByModule: {
      inicio: 'inicio-alertas',
      hato: 'hato-lista',
      repro: 'repro-agenda',
      manejo: 'manejo-pesajes',
      reportes: 'reportes-copias'
    },
    currentTheme: 'pradera',
    fincaNombre: '',
    operadorNombre: '',
    configUpdatedAt: '',
    dbStats: {},
    swReady: false,
    swVersion: '',
    storagePersisted: null,
    lastMergeSummary: null,
    lastMergeError: '',
    lastExportNotice: '',
    lastFincaNotice: '',
    inicioAgendaTopItems: []
  };

  let toastTimer = null;
  let historySeq = 0;
  let historySteps = 0;
  let historyInitialized = false;
  let historyTrail = [];
  let pendingHistoryTask = null;
  let restoreRequestSeq = 0;
  const overlayStack = [];
  let confirmModalState = null;
  let lastRenderedView = null;

  /* ========================================================================
     Registro Genérico de Módulos (Enrutador Liviano)
     Contrato mínimo:
       - id: string único (ej. 'hato', 'informes', 'reproduccion', 'termo', 'manejo')
       - match(viewName): boolean (o prefixes/views declarativos)
       - renderView(viewName, params)
       - bindViewEvents(viewName, params)
       - teardown(nextViewName) [opcional]
       - hasUnsavedChanges() [opcional]
       - discardUnsavedChanges() [opcional]
       - onBeforeEnter(viewName, params, options) [opcional]
       - onAfterDataSync() [opcional]
       - bootstrap() [opcional]
       - normalizeParams / getCurrentParams / serializeRouteKey / buildHash / parseHash / restoreRouteState [opcionales]
     ======================================================================== */

  const registeredModules = [];
  const registeredModulesById = new Map();
  let activeModule = null;
  let activeMainExtraClass = '';

  function deriveModuleMatcher(moduleDef) {
    if (typeof moduleDef.match === 'function') {
      return moduleDef.match;
    }
    const prefixes = Array.isArray(moduleDef.prefixes)
      ? moduleDef.prefixes.filter((p) => typeof p === 'string' && p)
      : [];
    const views = Array.isArray(moduleDef.views)
      ? new Set(moduleDef.views.filter((v) => typeof v === 'string' && v))
      : null;
    if (prefixes.length > 0 || (views && views.size > 0)) {
      return (viewName) => {
        if (typeof viewName !== 'string') return false;
        if (views && views.has(viewName)) return true;
        return prefixes.some((prefix) => viewName.startsWith(prefix));
      };
    }
    throw new Error(`El módulo "${moduleDef.id}" debe definir match(viewName), prefixes o views.`);
  }

  function registerModule(moduleDef) {
    if (!moduleDef || typeof moduleDef !== 'object') {
      throw new Error('Definición de módulo inválida al registrar en el enrutador.');
    }
    const id = typeof moduleDef.id === 'string' ? moduleDef.id.trim() : '';
    if (!id) {
      throw new Error('Todo módulo registrado debe incluir un "id" de texto no vacío.');
    }
    if (typeof moduleDef.renderView !== 'function') {
      throw new Error(`El módulo "${id}" debe implementar renderView(viewName, params).`);
    }
    if (typeof moduleDef.bindViewEvents !== 'function') {
      throw new Error(`El módulo "${id}" debe implementar bindViewEvents(viewName, params).`);
    }

    const normalized = Object.assign({}, moduleDef, {
      id,
      match: deriveModuleMatcher(moduleDef)
    });

    const existingIdx = registeredModules.findIndex((m) => m.id === id);
    if (existingIdx >= 0) {
      registeredModules[existingIdx] = normalized;
    } else {
      registeredModules.push(normalized);
    }
    registeredModulesById.set(id, normalized);
    return normalized;
  }

  function resolveModuleForView(viewName) {
    if (typeof viewName !== 'string' || !viewName) return null;
    for (let i = 0; i < registeredModules.length; i += 1) {
      const mod = registeredModules[i];
      if (mod.match(viewName)) {
        return mod;
      }
    }
    return null;
  }

  function getRegisteredModule(moduleId) {
    if (typeof moduleId !== 'string' || !moduleId) return null;
    return registeredModulesById.get(moduleId) || null;
  }

  window.CG_ROUTER = Object.freeze({
    registerModule,
    resolveModuleForView,
    getModule: getRegisteredModule
  });

  /* ========================================================================
     Utilidades seguras
     ======================================================================== */

  function escapeHTML(value) {
    const str = String(value === null || typeof value === 'undefined' ? '' : value);
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatDateTimeLocal(isoString) {
    if (!isoString) return 'Sin registro previo';
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return String(isoString);
    return d.toLocaleString('es-CO', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    });
  }

  function slugifyFileName(text) {
    const clean = String(text || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return clean || 'finca';
  }

  function buildBackupFileName(dateObj = new Date(), extension = 'json') {
    const year = dateObj.getFullYear();
    const month = String(dateObj.getMonth() + 1).padStart(2, '0');
    const day = String(dateObj.getDate()).padStart(2, '0');
    const hours = String(dateObj.getHours()).padStart(2, '0');
    const minutes = String(dateObj.getMinutes()).padStart(2, '0');
    const ext = extension === 'txt' ? 'txt' : 'json';
    return `hatajo-respaldo-${year}-${month}-${day}-${hours}${minutes}.${ext}`;
  }

  function canShareBackupFiles() {
    try {
      if (
        typeof navigator === 'undefined' ||
        typeof navigator.share !== 'function' ||
        typeof navigator.canShare !== 'function' ||
        typeof File !== 'function'
      ) {
        return false;
      }
      const probeFile = new File(['{}'], 'hatajo-respaldo.txt', { type: 'text/plain' });
      return navigator.canShare({ files: [probeFile] });
    } catch (_e) {
      return false;
    }
  }

  function readFileAsText(file) {
    if (file && typeof file.text === 'function') {
      return file.text();
    }
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('No fue posible leer el archivo seleccionado.'));
      reader.readAsText(file, 'UTF-8');
    });
  }

  function showToast(message, durationMs = 3600) {
    const toast = document.getElementById('field-toast');
    if (!toast) return;
    toast.textContent = message;
    toast.hidden = false;
    if (toastTimer) {
      clearTimeout(toastTimer);
    }
    toastTimer = setTimeout(() => {
      toast.hidden = true;
    }, durationMs);
  }

  function reportError(err, context) {
    if (typeof window.__cgReportError === 'function') {
      window.__cgReportError(err, context);
    } else {
      console.error(context, err);
    }
  }

  /* ========================================================================
     Sistema de 4 Temas de Color (persistido solo en localStorage)
     ======================================================================== */

  function getSavedTheme() {
    try {
      const raw = window.localStorage && window.localStorage.getItem(THEME_STORAGE_KEY);
      if (raw && Object.prototype.hasOwnProperty.call(THEME_BY_ID, raw)) {
        return raw;
      }
    } catch (_e) { /* noop */ }
    return 'pradera';
  }

  function syncThemeSelectorUI() {
    document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
      const choice = btn.getAttribute('data-theme-choice');
      const isActive = choice === state.currentTheme;
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });
  }

  function applyTheme(themeId, options = {}) {
    const validId = Object.prototype.hasOwnProperty.call(THEME_BY_ID, themeId) ? themeId : 'pradera';
    const theme = THEME_BY_ID[validId];
    state.currentTheme = validId;

    document.documentElement.setAttribute('data-theme', validId);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme.themeColor);
    }

    try {
      if (window.localStorage) {
        window.localStorage.setItem(THEME_STORAGE_KEY, validId);
      }
    } catch (_e) { /* noop */ }

    syncThemeSelectorUI();

    if (options && options.notify) {
      showToast(`Tema aplicado: ${theme.name}`);
    }
  }

  /* ========================================================================
     Sincronización de cabecera con Datos de la Finca
     ======================================================================== */

  async function refreshFarmIdentityAndStats() {
    const [fincaEntry, operadorEntry, stats] = await Promise.all([
      DB.getById('config', 'finca_nombre'),
      DB.getById('config', 'operador_nombre'),
      DB.getDatabaseStats()
    ]);

    state.fincaNombre = fincaEntry && typeof fincaEntry.valor === 'string' ? fincaEntry.valor : '';
    state.operadorNombre = operadorEntry && typeof operadorEntry.valor === 'string' ? operadorEntry.valor : '';

    const t1 = fincaEntry && fincaEntry.updated_at ? Date.parse(fincaEntry.updated_at) : 0;
    const t2 = operadorEntry && operadorEntry.updated_at ? Date.parse(operadorEntry.updated_at) : 0;
    if (t1 > 0 || t2 > 0) {
      state.configUpdatedAt = t1 >= t2 ? fincaEntry.updated_at : operadorEntry.updated_at;
    } else {
      state.configUpdatedAt = '';
    }

    state.dbStats = stats || {};
    updateHeaderIdentityDOM();
  }

  function updateHeaderIdentityDOM() {
    const topFinca = document.getElementById('topbar-finca-name');
    const drawerFinca = document.getElementById('drawer-finca-title');
    const drawerOperadorSubtitle = document.getElementById('drawer-operador-subtitle');
    const drawerOperadorName = document.getElementById('drawer-operador-name');

    const displayFinca = state.fincaNombre.trim() || 'Hatajo';
    const currentViewDef = VIEWS[state.currentView];
    const topTitle = state.currentView === 'inicio-alertas'
      ? displayFinca
      : (currentViewDef ? currentViewDef.title : displayFinca);

    if (topFinca) topFinca.textContent = topTitle;
    if (drawerFinca) drawerFinca.textContent = displayFinca;
    if (drawerOperadorSubtitle) {
      drawerOperadorSubtitle.textContent = state.fincaNombre.trim()
        ? 'Trabajo en corral sin internet'
        : 'Finca sin configurar';
    }
    if (drawerOperadorName) {
      drawerOperadorName.textContent = state.operadorNombre.trim() || 'Sin configurar';
    }
  }

  /* ========================================================================
     Almacenamiento Persistente (StorageManager)
     ======================================================================== */

  function getStorageStatusLabel() {
    return state.storagePersisted === true ? 'Almacenamiento protegido' : 'Estándar';
  }

  function updateStorageStatusDOM() {
    const label = getStorageStatusLabel();
    const isProtected = state.storagePersisted === true;
    document.querySelectorAll('[data-storage-persist-label]').forEach((el) => {
      el.textContent = label;
    });
    document.querySelectorAll('[data-storage-persist-badge]').forEach((el) => {
      el.textContent = label;
      el.classList.toggle('phase-badge--active', isProtected);
    });
    document.querySelectorAll('[data-storage-warn-notice]').forEach((el) => {
      el.hidden = state.storagePersisted !== false;
    });
  }

  async function refreshStoragePersistenceStatus() {
    try {
      if (navigator.storage && typeof navigator.storage.persisted === 'function') {
        const persisted = await navigator.storage.persisted();
        state.storagePersisted = Boolean(persisted);
        updateStorageStatusDOM();
      }
    } catch (_e) { /* noop silencioso */ }
  }

  async function requestPersistentStorage() {
    try {
      if (!navigator.storage) {
        return;
      }
      if (typeof navigator.storage.persisted === 'function') {
        const alreadyPersisted = await navigator.storage.persisted();
        if (alreadyPersisted) {
          state.storagePersisted = true;
          updateStorageStatusDOM();
          return;
        }
      }
      if (typeof navigator.storage.persist === 'function') {
        const granted = await navigator.storage.persist();
        state.storagePersisted = Boolean(granted);
        updateStorageStatusDOM();
      }
    } catch (_e) { /* noop silencioso */ }
  }

  /* ========================================================================
     Estado de Conexión y Service Worker (PWA Offline Real)
     ======================================================================== */

  function updateConnectionIndicator() {
    const offlineStrip = document.getElementById('offline-strip');
    const badge = document.getElementById('connection-badge');
    const drawerSw = document.getElementById('drawer-sw-status');
    const isOnline = navigator.onLine !== false;

    if (offlineStrip) {
      offlineStrip.hidden = isOnline;
    }

    if (badge) {
      badge.classList.toggle('conn-badge--offline', !isOnline);
    }

    if (drawerSw) {
      if (!isOnline) {
        drawerSw.textContent = 'Sin señal · Modo local';
      } else if (state.swReady) {
        drawerSw.textContent = 'Offline listo ✓';
      } else {
        drawerSw.textContent = 'Online · Local';
      }
    }
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) {
      return;
    }

    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data && (event.data.type === 'SW_ACTIVATED' || event.data.type === 'SW_STATUS')) {
        state.swReady = true;
        state.swVersion = event.data.version || '';
        updateConnectionIndicator();
      }
    });

    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register('./sw.js', { scope: './' })
        .then((registration) => {
          if (registration.active) {
            state.swReady = true;
            registration.active.postMessage({ type: 'PING_SW' });
          }
          registration.addEventListener('updatefound', () => {
            const installing = registration.installing;
            if (!installing) return;
            installing.addEventListener('statechange', () => {
              if (installing.state === 'activated' || installing.state === 'installed') {
                state.swReady = true;
                updateConnectionIndicator();
              }
            });
          });
          return navigator.serviceWorker.ready;
        })
        .then((readyReg) => {
          state.swReady = true;
          if (readyReg && readyReg.active) {
            readyReg.active.postMessage({ type: 'PING_SW' });
          }
          updateConnectionIndicator();
        })
        .catch((err) => {
          // En protocolos file:// el SW no aplica, pero no debe bloquear el uso de la interfaz
          console.warn('Service Worker no registrado en este protocolo:', err);
        });
    });
  }

  /* ========================================================================
     Menú Lateral (Drawer) y Acordeón de 5 Módulos
     ======================================================================== */

  function isDrawerOpen() {
    const drawer = document.getElementById('nav-drawer');
    return Boolean(drawer && drawer.classList.contains('is-open'));
  }

  function openDrawer() {
    const drawer = document.getElementById('nav-drawer');
    const backdrop = document.getElementById('drawer-backdrop');
    const openBtn = document.getElementById('btn-open-drawer');
    if (!drawer || !backdrop) return;

    if (isDrawerOpen()) return;

    collapseAllAccordionModules();
    const drawerBody = drawer.querySelector('.drawer__body');
    if (drawerBody) drawerBody.scrollTop = 0;

    drawer.classList.add('is-open');
    drawer.setAttribute('aria-hidden', 'false');
    backdrop.classList.add('is-visible');
    document.body.classList.add('drawer-open');
    if (openBtn) openBtn.setAttribute('aria-expanded', 'true');

    const closeBtn = document.getElementById('btn-close-drawer');
    if (closeBtn) closeBtn.focus();

    pushOverlay('drawer', (opts) => closeDrawer(false, opts));
  }

  function closeDrawer(restoreFocus = false, options = {}) {
    const drawer = document.getElementById('nav-drawer');
    const backdrop = document.getElementById('drawer-backdrop');
    const openBtn = document.getElementById('btn-open-drawer');
    if (!drawer || !backdrop) return;

    if (!drawer.classList.contains('is-open')) return;

    drawer.classList.remove('is-open');
    collapseAllAccordionModules();
    drawer.setAttribute('aria-hidden', 'true');
    backdrop.classList.remove('is-visible');
    document.body.classList.remove('drawer-open');
    if (openBtn) {
      openBtn.setAttribute('aria-expanded', 'false');
      if (restoreFocus) openBtn.focus();
    }

    if (!(options && options.fromPopState)) {
      notifyOverlayClosed('drawer', { syncHistory: !(options && options.syncHistory === false) });
    }
  }

  function collapseAllAccordionModules() {
    document.querySelectorAll('#nav-drawer .accordion-group[data-accordion-module]').forEach((group) => {
      group.classList.remove('is-expanded');
      const trigger = group.querySelector('.accordion-trigger');
      if (trigger) trigger.setAttribute('aria-expanded', 'false');
    });
  }

  function toggleAccordionModule(moduleId) {
    const group = document.querySelector(`.accordion-group[data-accordion-module="${moduleId}"]`);
    if (!group) return;
    const trigger = group.querySelector('.accordion-trigger');
    const willExpand = !group.classList.contains('is-expanded');
    group.classList.toggle('is-expanded', willExpand);
    if (trigger) trigger.setAttribute('aria-expanded', willExpand ? 'true' : 'false');
  }

  /* ========================================================================
     Renderizado de Vistas (Fase 1 Funcional + Vistas Limpias "Módulo listo para Fase X")
     ======================================================================== */

  function renderSubnavStrip(moduleId) {
    const strip = document.getElementById('module-subnav');
    if (!strip) return;
    const mod = MODULES[moduleId];
    if (!mod) {
      strip.innerHTML = '';
      return;
    }

    const options = [];
    const activeViewDef = VIEWS[state.currentView];
    if (activeViewDef && activeViewDef.subnavLabel) {
      options.push(`<option value="${escapeHTML(state.currentView)}" selected>${escapeHTML(activeViewDef.subnavLabel)}</option>`);
    }
    mod.views.forEach((vId) => {
      const v = VIEWS[vId];
      const isActive = vId === state.currentView;
      options.push(`<option value="${escapeHTML(vId)}"${isActive ? ' selected' : ''}>${escapeHTML(v.title)}</option>`);
    });

    strip.innerHTML = `
      <div class="module-subnav__inner">
        <label class="module-subnav__label" for="select-module-subnav">${escapeHTML(mod.shortLabel)}</label>
        <select id="select-module-subnav" class="form-input form-select module-subnav__select" aria-label="Subsección de ${escapeHTML(mod.label)}">
          ${options.join('')}
        </select>
      </div>
    `;
  }

  function renderStoreStatsGrid() {
    return `
      <div class="store-grid">
        ${DB.ALL_STORES.map((storeName) => {
          const stat = state.dbStats[storeName] || { active: 0, deleted: 0, total: 0 };
          const label = storeName === 'fotos' ? 'fotos (excl.)' : storeName;
          return `
            <div class="store-chip">
              <span class="store-chip__name">${escapeHTML(label)}</span>
              <span class="store-chip__count" title="Registros activos: ${stat.active} | Borrados lógicos: ${stat.deleted}">${stat.active}</span>
            </div>
          `;
        }).join('')}
      </div>
    `;
  }

  function renderFarmConfigCard() {
    const hasSavedValues = Boolean(state.fincaNombre.trim() || state.operadorNombre.trim());
    return `
      <article class="field-card field-card--highlight">
        <div class="field-card__header">
          <div>
            <h2 class="field-card__title">Datos de la finca</h2>
            <p class="field-card__subtitle">Identificación de la finca y del encargado guardada en este teléfono sin internet.</p>
          </div>
          <span class="phase-badge phase-badge--active">Local</span>
        </div>

        <form id="form-datos-finca" novalidate>
          <div class="form-grid form-grid--two">
            <div class="form-field">
              <label class="form-label" for="input-finca-nombre">Nombre de la finca</label>
              <input
                type="text"
                id="input-finca-nombre"
                name="finca_nombre"
                class="form-input"
                maxlength="90"
                autocomplete="organization"
                placeholder="Ej. Hacienda La Esperanza"
                value="${escapeHTML(state.fincaNombre)}"
              >
            </div>

            <div class="form-field">
              <label class="form-label" for="input-operador-nombre">Nombre del operador / encargado</label>
              <input
                type="text"
                id="input-operador-nombre"
                name="operador_nombre"
                class="form-input"
                maxlength="90"
                autocomplete="name"
                placeholder="Ej. Juan Carlos Gómez"
                value="${escapeHTML(state.operadorNombre)}"
              >
            </div>
          </div>

          <p class="form-hint" style="margin-top: 8px;">
            ${hasSavedValues && state.configUpdatedAt
              ? `Última actualización guardada en dispositivo: <strong>${escapeHTML(formatDateTimeLocal(state.configUpdatedAt))}</strong>`
              : 'Aún no se han registrado datos de la finca en este teléfono.'}
          </p>

          <div class="btn-row">
            <button type="submit" id="btn-guardar-finca" class="btn btn--primary">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/>
                <polyline points="17 21 17 13 7 13 7 21"/>
                <polyline points="7 3 7 8 15 8"/>
              </svg>
              <span>Guardar datos de la finca</span>
            </button>
          </div>
        </form>

        ${state.lastFincaNotice
          ? `<div id="finca-save-banner" class="status-banner status-banner--ok" role="status">${escapeHTML(state.lastFincaNotice)}</div>`
          : ''}
      </article>
    `;
  }

  function renderThemeSelectorCard() {
    const itemsHTML = THEMES.map((t) => {
      const isActive = t.id === state.currentTheme;
      return `
        <button
          type="button"
          class="theme-option${isActive ? ' is-active' : ''}"
          data-theme-choice="${escapeHTML(t.id)}"
          aria-pressed="${isActive ? 'true' : 'false'}"
        >
          <span class="theme-swatch theme-swatch--${escapeHTML(t.id)}" aria-hidden="true"></span>
          <span class="theme-option__meta">
            <span class="theme-option__name">${escapeHTML(t.name)}</span>
            <span class="theme-option__desc">${escapeHTML(t.desc)}</span>
          </span>
        </button>
      `;
    }).join('');

    return `
      <article class="field-card">
        <div class="field-card__header">
          <div>
            <h2 class="field-card__title">Tema de colores</h2>
            <p class="field-card__subtitle">Se guarda solo en este teléfono (<code>localStorage</code>) y no interfiere al sincronizar respaldos <code>.json</code> con otro dispositivo.</p>
          </div>
        </div>
        <div class="theme-picker-grid" role="group" aria-label="Seleccionar tema de colores">
          ${itemsHTML}
        </div>
      </article>
    `;
  }

  function renderMergeSummaryBlock() {
    if (state.lastMergeError) {
      return `
        <div id="merge-result-banner" class="status-banner status-banner--error" role="alert">
          <strong>Importación rechazada sin modificar su base de datos:</strong><br>
          ${escapeHTML(state.lastMergeError)}
        </div>
      `;
    }

    if (!state.lastMergeSummary) {
      return '';
    }

    const s = state.lastMergeSummary;
    const storeDetails = Object.keys(s.by_store || {})
      .filter((name) => s.by_store[name].evaluated > 0)
      .map((name) => {
        const item = s.by_store[name];
        return `<li class="spec-list__item">
          <span class="spec-list__key">${escapeHTML(name)}</span>
          <span class="spec-list__val">+${item.added} agregados · ↻ ${item.updated} actualizados · = ${item.skipped} omitidos</span>
        </li>`;
      })
      .join('');

    const clockSkew = s.clock_skew_warning;
    const clockSkewHTML = (clockSkew && clockSkew.detected)
      ? `
        <div class="warning-box" role="alert" style="margin-top: 12px;">
          <strong>Aviso: hora del teléfono desajustada</strong>
          <div style="font-size: 0.86rem; margin-top: 4px; font-weight: 500;">
            Se detectaron <strong>${clockSkew.future_records_count}</strong> registro(s) con fecha en el futuro
            (hasta ~${clockSkew.max_ahead_minutes} min adelante de este dispositivo).
            Alguno de los teléfonos tiene el reloj desajustado; verifique la fecha y hora antes de volver a sincronizar.
          </div>
        </div>
      `
      : '';

    const dupChapetas = Array.isArray(s.duplicate_chapetas) ? s.duplicate_chapetas : [];
    const dupChapetasHTML = dupChapetas.length > 0
      ? `
        <div class="warning-box" role="alert" style="margin-top: 12px;">
          <strong>Aviso: se detectaron ${dupChapetas.length} chapeta(s) duplicada(s) en animales activos</strong>
          <ul class="spec-list" style="margin-top: 8px;">
            ${dupChapetas.map((group) => {
              const details = (group.animals || []).map((a) => {
                const parts = [`#${a.chapeta}`];
                if (a.nombre) parts.push(a.nombre);
                if (a.estado) parts.push(a.estado);
                return parts.join(' · ');
              }).join(' / ');
              return `<li class="spec-list__item">
                <span class="spec-list__key">#${escapeHTML(group.chapeta)} (${group.count})</span>
                <span class="spec-list__val">${escapeHTML(details)}</span>
              </li>`;
            }).join('')}
          </ul>
          <div class="btn-row" style="margin-top: 10px;">
            <button type="button" class="btn btn--secondary btn--sm" data-goto-view="hato-lista">Revisar en Hato</button>
          </div>
        </div>
      `
      : '';

    return `
      <div id="merge-result-banner" class="status-banner status-banner--ok" role="status">
        <div>
          <strong>Fusión completada con éxito</strong>
          <div style="font-size: 0.84rem; margin-top: 2px;">
            Respaldo origen (${escapeHTML(formatDateTimeLocal(s.source_exported_at))}) · ${s.evaluated} registros evaluados
          </div>
        </div>

        <div class="merge-metrics">
          <div class="metric-box metric-box--added">
            <span id="metric-added" class="metric-box__num">${s.added}</span>
            <span class="metric-box__label">Agregados</span>
          </div>
          <div class="metric-box metric-box--updated">
            <span id="metric-updated" class="metric-box__num">${s.updated}</span>
            <span class="metric-box__label">Actualizados</span>
          </div>
          <div class="metric-box">
            <span id="metric-skipped" class="metric-box__num">${s.skipped}</span>
            <span class="metric-box__label">Omitidos (antiguos)</span>
          </div>
        </div>

        ${storeDetails ? `<ul class="spec-list">${storeDetails}</ul>` : ''}
      </div>
      ${clockSkewHTML}
      ${dupChapetasHTML}
    `;
  }

  function renderExportImportCard(mode) {
    const isMergeFocused = mode === 'fusionar';
    const shareSupported = canShareBackupFiles();
    const storageLabel = getStorageStatusLabel();
    return `
      <article class="field-card ${isMergeFocused ? 'field-card--highlight' : ''}">
        <div class="field-card__header">
          <div>
            <h2 class="field-card__title">${isMergeFocused ? 'Sincronización y fusión entre dispositivos' : 'Respaldo liviano y restauración (.json)'}</h2>
            <p class="field-card__subtitle">
              ${isMergeFocused
                ? 'Valida todo antes de escribir, actualiza por "id" conservando la fecha "updated_at" más reciente (con desempate determinista), une lotes sin repetir, preserva preferencias locales y avisa si aparecen chapetas repetidas.'
                : 'Exporta todos los almacenes de texto (excluyendo "fotos" para envío rápido por WhatsApp, Bluetooth o cable) o fusiona un respaldo existente.'}
            </p>
          </div>
          <span class="phase-badge phase-badge--active">Esquema v${DB.SCHEMA_VERSION}</span>
        </div>

        <div class="btn-row">
          <button type="button" id="btn-exportar-respaldo" class="btn ${isMergeFocused ? 'btn--secondary' : 'btn--primary'}">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
              <polyline points="7 10 12 15 17 10"/>
              <line x1="12" y1="15" x2="12" y2="3"/>
            </svg>
            <span>Exportar respaldo (.json)</span>
          </button>

          ${shareSupported ? `
            <button type="button" id="btn-compartir-respaldo" class="btn btn--secondary">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="18" cy="5" r="3"/>
                <circle cx="6" cy="12" r="3"/>
                <circle cx="18" cy="19" r="3"/>
                <line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/>
                <line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/>
              </svg>
              <span>Compartir respaldo</span>
            </button>
          ` : ''}

          <button type="button" id="btn-importar-fusionar" class="btn btn--earth">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
              <polyline points="17 8 12 3 7 8"/>
              <line x1="12" y1="3" x2="12" y2="15"/>
            </svg>
            <span>Importar y fusionar (.json / .txt)</span>
          </button>

          <input
            type="file"
            id="input-archivo-respaldo"
            class="sr-only"
            accept=".json,.txt,application/json,text/plain,*/*"
          >
        </div>

        <p class="form-hint" style="margin-top: 10px;">
          Estado del almacenamiento en este teléfono: <strong data-storage-persist-label>${escapeHTML(storageLabel)}</strong>
        </p>

        ${state.lastExportNotice
          ? `<div id="export-result-banner" class="status-banner status-banner--ok" role="status">${escapeHTML(state.lastExportNotice)}</div>`
          : ''}

        ${renderMergeSummaryBlock()}
      </article>
    `;
  }

  function isFotosBackupHostView(viewId) {
    return viewId === 'reportes-copias' || viewId === 'reportes-fusionar';
  }

  function renderFotosBackupCard() {
    const fotosBackupMod = window.CG_FOTOS_BACKUP;
    if (!fotosBackupMod || typeof fotosBackupMod.renderCard !== 'function') {
      return '';
    }
    const fotoStat = state.dbStats && state.dbStats.fotos ? state.dbStats.fotos : { active: 0 };
    return fotosBackupMod.renderCard({
      photoCount: Number(fotoStat.active) || 0
    });
  }

  function getActiveLeaveConfirmOptions() {
    const mod = resolveModuleForView(state.currentView);
    if (mod && typeof mod.hasUnsavedChanges === 'function' && mod.hasUnsavedChanges()) {
      return {
        message: 'Tienes cambios sin guardar. ¿Quieres salir y descartarlos?',
        stayLabel: 'Seguir editando',
        leaveLabel: 'Salir sin guardar'
      };
    }
    const fotosBackupMod = window.CG_FOTOS_BACKUP;
    if (
      isFotosBackupHostView(state.currentView) &&
      fotosBackupMod &&
      typeof fotosBackupMod.hasUnsavedChanges === 'function' &&
      fotosBackupMod.hasUnsavedChanges() &&
      typeof fotosBackupMod.getLeaveConfirmOptions === 'function'
    ) {
      return fotosBackupMod.getLeaveConfirmOptions();
    }
    return {
      message: 'Tienes cambios sin guardar. ¿Quieres salir y descartarlos?',
      stayLabel: 'Seguir editando',
      leaveLabel: 'Salir sin guardar'
    };
  }

  function renderCopiasView() {
    const storageLabel = getStorageStatusLabel();
    const isProtected = state.storagePersisted === true;
    return `
      <header class="view-header">
        <span class="view-header__kicker">Reportes y Datos</span>
        <h1 class="view-header__title">Copias de seguridad</h1>
        <p class="view-header__desc">Configure los datos de la finca, revise el almacenamiento del teléfono y guarde copias de respaldo livianas.</p>
      </header>

      ${renderFarmConfigCard()}
      ${renderThemeSelectorCard()}
      ${renderExportImportCard('copias')}
      ${renderFotosBackupCard()}

      <article class="field-card">
        <div class="field-card__header">
          <div>
            <h2 class="field-card__title">Estado de ControlGanaderoDB (v${DB.DB_VERSION})</h2>
            <p class="field-card__subtitle">Registros almacenados localmente en este teléfono.</p>
          </div>
          <span data-storage-persist-badge class="phase-badge${isProtected ? ' phase-badge--active' : ''}">${escapeHTML(storageLabel)}</span>
        </div>
        ${renderStoreStatsGrid()}
      </article>
    `;
  }

  function renderFusionarView() {
    return `
      <header class="view-header">
        <span class="view-header__kicker">Reportes y Datos</span>
        <h1 class="view-header__title">Fusionar 2º teléfono</h1>
        <p class="view-header__desc">Una el trabajo de campo de dos teléfonos sin internet: los registros se actualizan por ID y se avisa si aparecen chapetas repetidas.</p>
      </header>

      ${renderExportImportCard('fusionar')}

      <article class="field-card field-card--earth">
        <h2 class="field-card__title">Procedimiento seguro en corral (sin internet)</h2>
        <ul class="spec-list">
          <li class="spec-list__item">
            <span class="spec-list__key">1. Teléfono A</span>
            <span class="spec-list__val">Toque "Exportar respaldo (.json)" o "Compartir respaldo" y envíe el archivo por WhatsApp, Bluetooth, Quick Share o cable USB.</span>
          </li>
          <li class="spec-list__item">
            <span class="spec-list__key">2. Teléfono B</span>
            <span class="spec-list__val">Toque "Importar y fusionar (.json / .txt)" y elija el archivo recibido (.json o .txt). El sistema valida todo el archivo antes de escribir.</span>
          </li>
          <li class="spec-list__item">
            <span class="spec-list__key">3. Regla LWW</span>
            <span class="spec-list__val">Por cada "id" (o "clave" en config), se actualiza con la fecha "updated_at" más reciente (con desempate determinista si empatan). Los lotes se unen sin repetir, las preferencias locales de este teléfono se conservan y el sistema avisa si aparecen chapetas repetidas.</span>
          </li>
        </ul>
      </article>

      ${renderFotosBackupCard()}

      ${renderFarmConfigCard()}
      ${renderThemeSelectorCard()}
    `;
  }

  function renderPhasePlaceholderView(viewId) {
    const view = VIEWS[viewId];
    const mod = MODULES[view.module];
    const linkedStoresHTML = (view.stores || [])
      .map((storeName) => {
        const def = DB.STORE_DEFINITIONS[storeName];
        const stat = state.dbStats[storeName] || { active: 0 };
        const indicesText = def.indices.length > 0 ? def.indices.join(', ') : '(clave directa)';
        return `
          <li class="spec-list__item">
            <span class="spec-list__key">${escapeHTML(storeName)}</span>
            <span class="spec-list__val">keyPath: "${escapeHTML(def.keyPath)}" · índices: [${escapeHTML(indicesText)}] · activos: ${stat.active}</span>
          </li>
        `;
      })
      .join('');

    return `
      <header class="view-header">
        <span class="view-header__kicker">${escapeHTML(mod.label)}</span>
        <h1 class="view-header__title">${escapeHTML(view.title)}</h1>
        <p class="view-header__desc">${escapeHTML(view.summary)}</p>
      </header>

      <article class="field-card field-card--earth">
        <div class="field-card__header">
          <div>
            <h2 class="field-card__title">Módulo listo para Fase ${view.phase}</h2>
            <p class="field-card__subtitle">
              La arquitectura de navegación, el caché offline y los almacenes en <strong>ControlGanaderoDB v1</strong> ya están habilitados para esta pantalla.
            </p>
          </div>
          <span class="phase-badge">Fase ${view.phase}</span>
        </div>

        <ul class="spec-list">
          ${linkedStoresHTML}
        </ul>

        <div class="btn-row">
          <button type="button" id="btn-goto-fase1" class="btn btn--primary" data-goto-view="reportes-copias">
            <span>Ir a Datos de la finca y Respaldos (Fase 1)</span>
          </button>
        </div>
      </article>
    `;
  }

  /* ========================================================================
     Portada "Inicio" — Tarjetas KPI con acento + Barra segmentada y tabla
     ======================================================================== */

  function formatTodayBadgeLabel() {
    const dayText = new Date().toLocaleDateString('es-CO', { day: 'numeric', month: 'short' });
    return `Hoy · ${dayText}`;
  }

  function buildHerdBarsHTML(byCategory, totalActive) {
    if (!totalActive || totalActive <= 0) {
      return `
        <div class="herd-bars-empty">
          <div class="herd-segbar herd-segbar--empty" aria-hidden="true">
            <span class="herd-segbar__ghost" style="flex-grow: 4;"></span>
            <span class="herd-segbar__ghost" style="flex-grow: 2;"></span>
            <span class="herd-segbar__ghost" style="flex-grow: 1;"></span>
          </div>
          <h3 class="herd-bars-empty__title">Aún no hay animales activos</h3>
          <p class="herd-bars-empty__desc">Registre el primer bovino para ver la composición real de su hato por categoría.</p>
          <button type="button" class="btn btn--primary btn--sm" data-action="inicio-new-animal">+ Registrar primer animal</button>
        </div>
      `;
    }

    const sortedCategories = (Array.isArray(byCategory) ? byCategory : [])
      .map((cat, index) => ({ cat, index }))
      .sort((a, b) => {
        const aHas = a.cat.count > 0 ? 1 : 0;
        const bHas = b.cat.count > 0 ? 1 : 0;
        if (aHas !== bHas) return bHas - aHas;
        if (aHas === 1 && b.cat.count !== a.cat.count) {
          return b.cat.count - a.cat.count;
        }
        return a.index - b.index;
      })
      .map((entry) => entry.cat);

    const activeCategories = sortedCategories.filter((cat) => (Number(cat.count) || 0) > 0);
    const segmentsHTML = activeCategories.map((cat) => {
      const count = Number(cat.count) || 0;
      const rawPct = (count / totalActive) * 100;
      const roundedPct = Math.round(rawPct);
      const pctText = roundedPct === 0 ? '<1%' : `${roundedPct}%`;
      const countUnit = count === 1 ? 'animal' : 'animales';
      return `<button
        type="button"
        class="herd-segbar__seg"
        data-goto-cat="${escapeHTML(cat.key)}"
        style="flex-grow: ${count}; background-color: var(${escapeHTML(cat.colorVar)});"
        title="${escapeHTML(cat.label)}: ${count} ${countUnit} (${pctText})"
        aria-label="${escapeHTML(cat.label)}: ${count} ${countUnit} (${pctText}). Tocar para filtrar en Hato"
      ></button>`;
    }).join('');

    const rowsHTML = sortedCategories.map((cat) => {
      const count = Number(cat.count) || 0;
      const isActive = count > 0;
      const rawPct = isActive ? (count / totalActive) * 100 : 0;
      const roundedPct = isActive ? Math.round(rawPct) : 0;
      const pctText = !isActive ? '—' : (roundedPct === 0 ? '<1%' : `${roundedPct}%`);
      const countUnit = count === 1 ? 'animal' : 'animales';
      const rowCls = isActive ? 'herd-cat-row' : 'herd-cat-row herd-cat-row--empty';
      const attrs = isActive
        ? ` data-goto-cat="${escapeHTML(cat.key)}" aria-label="${escapeHTML(cat.label)}: ${count} ${countUnit} (${pctText}). Tocar para filtrar en Hato"`
        : ` disabled aria-label="${escapeHTML(cat.label)}: 0 animales"`;

      return `
        <button type="button" class="${rowCls}"${attrs}>
          <span class="herd-cat-row__label">
            <span class="herd-cat-row__dot" style="background-color: var(${escapeHTML(cat.colorVar)});" aria-hidden="true"></span>
            <span class="herd-cat-row__name">${escapeHTML(cat.label)}</span>
          </span>
          <span class="herd-cat-row__count">${count}</span>
          <span class="herd-cat-row__pct">${pctText}</span>
          <span class="herd-cat-row__chev" aria-hidden="true"></span>
        </button>
      `;
    }).join('');

    const totalUnit = totalActive === 1 ? 'animal activo' : 'animales activos';
    return `
      <div class="herd-segbar" role="group" aria-label="Distribución proporcional del hato por categoría">
        ${segmentsHTML}
      </div>
      <div class="herd-cat-table" role="group" aria-label="Desglose tocable por categoría">
        <div class="herd-cat-table__head" aria-hidden="true">
          <span>Categoría</span>
          <span class="herd-cat-table__num-head">Cant.</span>
          <span class="herd-cat-table__num-head">%</span>
          <span></span>
        </div>
        ${rowsHTML}
      </div>
      <p class="herd-bars__footer">Total: <strong>${totalActive}</strong> ${totalUnit}</p>
    `;
  }

  function renderInicioAgendaCardHTML() {
    const reproMod = getRegisteredModule('reproduccion');
    const agenda = reproMod && typeof reproMod.getSharedAgenda === 'function'
      ? reproMod.getSharedAgenda()
      : { items: [], totalPending: 0, overdueCount: 0, todayCount: 0, upcomingCount: 0 };
    const topItems = Array.isArray(agenda.items) ? agenda.items.slice(0, 5) : [];
    state.inicioAgendaTopItems = topItems;
    const totalPending = Number(agenda.totalPending) || 0;
    const remaining = Math.max(0, totalPending - topItems.length);
    const agendaDateLabel = formatTodayBadgeLabel();
    const countLabel = totalPending === 0
      ? 'Al día'
      : `${totalPending} ${totalPending === 1 ? 'pendiente' : 'pendientes'}`;

    return `
      <article class="field-card agenda-card">
        <div class="field-card__header" style="margin-bottom: 10px;">
          <div>
            <h2 class="field-card__title">Agenda reproductiva</h2>
            <p class="field-card__subtitle" style="margin-top:2px;">
              ${totalPending === 0
                ? 'Sin alertas activas ni tareas vencidas.'
                : `${agenda.overdueCount > 0 ? `${agenda.overdueCount} atrasado(s) · ` : ''}${agenda.todayCount > 0 ? `${agenda.todayCount} hoy · ` : ''}${agenda.upcomingCount > 0 ? `${agenda.upcomingCount} próximo(s)` : ''}`.replace(/ · $/, '')}
            </p>
          </div>
          <div class="inicio-agenda-badges">
            <span class="inicio-agenda-count${agenda.overdueCount > 0 ? ' is-overdue' : (totalPending === 0 ? ' is-ok' : '')}">${escapeHTML(countLabel)}</span>
            <span class="agenda-date-pill">${escapeHTML(agendaDateLabel)}</span>
          </div>
        </div>

        ${topItems.length === 0 ? `
          <div class="agenda-empty">
            <span class="agenda-empty__icon" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/>
                <line x1="8" y1="3" x2="8" y2="7"/>
                <line x1="16" y1="3" x2="16" y2="7"/>
                <line x1="3.5" y1="9.5" x2="20.5" y2="9.5"/>
                <path d="M12 12.2c1.7 2 2.5 3.1 2.5 4.2a2.5 2.5 0 0 1-5 0c0-1.1.8-2.2 2.5-4.2z"/>
              </svg>
            </span>
            <div class="agenda-empty__body">
              <p class="agenda-empty__title">Sin pendientes programados</p>
              <p class="agenda-empty__desc">Cuando registre servicios, protocolos IATF, partos cercanos o alertas del termo, aquí verá los 5 más urgentes.</p>
            </div>
          </div>
        ` : `
          <div class="inicio-agenda-list" role="list">
            ${topItems.map((it, idx) => `
              <button
                type="button"
                class="repro-agenda-item inicio-agenda-item${it.severity === 'danger' ? ' repro-agenda-item--danger' : (it.severity === 'warn' && it.category === 'retorno' ? ' repro-agenda-item--peak' : '')}"
                data-inicio-agenda-idx="${idx}"
                role="listitem"
              >
                <div class="repro-agenda-item__body">
                  <strong>${escapeHTML(it.title)}</strong>
                  <span>${escapeHTML(it.subtitle)}</span>
                </div>
                <span class="repro-pill ${escapeHTML(it.pillClass || 'repro-pill--info')}">${escapeHTML(it.pillText)}</span>
              </button>
            `).join('')}
          </div>
          ${remaining > 0 ? `<p class="inicio-agenda-more">+ ${remaining} ${remaining === 1 ? 'pendiente más' : 'pendientes más'} en la agenda completa.</p>` : ''}
        `}

        <div class="btn-row" style="margin-top: 12px;">
          <button type="button" class="btn btn--primary btn--sm" data-goto-view="repro-agenda">
            <span>Ver agenda completa</span>
          </button>
        </div>

        <div class="agenda-quick-links">
          <button type="button" class="agenda-chip-link" data-goto-view="inicio-iatf">Protocolos IATF</button>
          <button type="button" class="agenda-chip-link" data-goto-view="inicio-partos">Próximos partos</button>
          <button type="button" class="agenda-chip-link" data-goto-view="reportes-prenez">Indicadores preñez</button>
        </div>
      </article>
    `;
  }

  function renderInicioRetirosCardHTML() {
    const sanidadMod = getRegisteredModule('sanidad');
    const summary = sanidadMod && typeof sanidadMod.getInicioRetirosSummary === 'function'
      ? sanidadMod.getInicioRetirosSummary()
      : { totalAnimals: 0, carneCount: 0, lecheCount: 0, items: [] };

    if (!summary || summary.totalAnimals === 0) {
      return `
        <article class="field-card inicio-retiros-card inicio-retiros-card--clear">
          <div class="inicio-retiros-clear-row">
            <div class="inicio-retiros-clear-row__body">
              <span class="inicio-retiros-dot" aria-hidden="true"></span>
              <span><strong>Retiros sanitarios activos</strong> · Ninguno hoy</span>
            </div>
            <button type="button" class="btn-link" data-goto-view="inicio-retiros">Sanidad →</button>
          </div>
        </article>
      `;
    }

    const topItems = Array.isArray(summary.items) ? summary.items.slice(0, 5) : [];
    const remaining = Math.max(0, summary.totalAnimals - topItems.length);
    const totalLabel = summary.totalAnimals === 1
      ? '1 animal en retiro'
      : `${summary.totalAnimals} animales en retiro`;

    return `
      <article class="field-card inicio-retiros-card inicio-retiros-card--alert">
        <div class="field-card__header" style="margin-bottom: 10px;">
          <div>
            <h2 class="field-card__title">Retiros sanitarios activos</h2>
            <p class="field-card__subtitle" style="margin-top:2px;">
              ${escapeHTML(`${summary.carneCount} carne · ${summary.lecheCount} leche`)}
            </p>
          </div>
          <span class="inicio-agenda-count is-overdue">${escapeHTML(totalLabel)}</span>
        </div>

        <div class="inicio-agenda-list" role="list">
          ${topItems.map((it) => {
            const a = it.animal || {};
            const detailParts = [];
            if (it.carne) {
              detailParts.push(`Carne ${it.carne.diasRestantes} d (${it.carne.producto || 'Trat.'})`);
            }
            if (it.leche) {
              detailParts.push(`Leche ${it.leche.diasRestantes} d (${it.leche.producto || 'Trat.'})`);
            }
            const pillDias = it.minDiasRestantes === 1 ? '1 día' : `${it.minDiasRestantes} días`;
            return `
              <button
                type="button"
                class="repro-agenda-item inicio-agenda-item repro-agenda-item--danger"
                data-inicio-retiro-animal="${escapeHTML(it.animal_id)}"
                role="listitem"
              >
                <div class="repro-agenda-item__body">
                  <strong>#${escapeHTML(a.chapeta || '')}${a.nombre ? ` · ${escapeHTML(a.nombre)}` : ''}</strong>
                  <span>${escapeHTML(detailParts.join(' · '))}</span>
                </div>
                <span class="repro-pill repro-pill--danger">${escapeHTML(pillDias)}</span>
              </button>
            `;
          }).join('')}
        </div>

        ${remaining > 0 ? `<p class="inicio-agenda-more">+ ${remaining} ${remaining === 1 ? 'animal más' : 'animales más'} en retiro.</p>` : ''}

        <div class="btn-row" style="margin-top: 12px;">
          <button type="button" class="btn btn--danger-outline btn--sm" data-goto-view="inicio-retiros">
            <span>Ver retiros activos</span>
          </button>
        </div>
      </article>
    `;
  }

  function renderInicioDashboardView() {
    const hatoMod = getRegisteredModule('hato');
    const summary = hatoMod && typeof hatoMod.getHerdSummary === 'function'
      ? hatoMod.getHerdSummary()
      : { totalActive: 0, totalInactive: 0, totalLotes: 0, byCategory: [] };

    const fincaDisplay = state.fincaNombre.trim() || 'Mi finca ganadera';
    const needsIdentitySetup = !state.fincaNombre.trim() || !state.operadorNombre.trim();
    const barsSubtitle = summary.totalActive > 0
      ? 'Toque un segmento o categoría para ver ese grupo en Hato.'
      : 'Composición actual del hato activo por categoría.';

    return `
      <article class="field-card farm-summary-card">
        <div class="farm-summary-card__head">
          <div>
            <span class="farm-summary-card__kicker">Resumen de la finca</span>
            <h1 class="farm-summary-card__title">${escapeHTML(fincaDisplay)}</h1>
          </div>
          <button type="button" class="btn btn--primary btn--sm" data-action="inicio-new-animal">
            <span>+ Nuevo animal</span>
          </button>
        </div>

        <div class="farm-summary-stats">
          <button type="button" class="summary-kpi summary-kpi--accent" data-goto-view="hato-lista">
            <span class="summary-kpi__num">${summary.totalActive}</span>
            <span class="summary-kpi__label">${summary.totalActive === 1 ? 'Animal activo' : 'Animales activos'}</span>
          </button>
          <button type="button" class="summary-kpi summary-kpi--earth" data-goto-view="hato-lotes">
            <span class="summary-kpi__num">${summary.totalLotes}</span>
            <span class="summary-kpi__label">${summary.totalLotes === 1 ? 'Lote registrado' : 'Lotes registrados'}</span>
          </button>
        </div>

        ${needsIdentitySetup ? `
          <p class="farm-summary-card__config-hint">
            <button type="button" class="btn-link" data-goto-view="reportes-copias">Configurar nombre de la finca y operador →</button>
          </p>
        ` : ''}

        ${summary.totalActive > 0 ? `
          <div class="inicio-storage-tip" data-storage-warn-notice${state.storagePersisted === false ? '' : ' hidden'}>
            <span>Almacenamiento estándar: guarde copias de respaldo periódicas.</span>
            <button type="button" class="btn-link" data-goto-view="reportes-copias">Respaldar →</button>
          </div>
        ` : ''}
      </article>

      ${renderInicioRetirosCardHTML()}

      ${renderInicioAgendaCardHTML()}

      <article class="field-card herd-bars-card">
        <div class="field-card__header" style="margin-bottom: 4px;">
          <div>
            <h2 class="field-card__title">Distribución del hato</h2>
            <p class="field-card__subtitle">${barsSubtitle}</p>
          </div>
        </div>
        ${buildHerdBarsHTML(summary.byCategory, summary.totalActive)}
      </article>
    `;
  }

  /* ========================================================================
     Acciones del Módulo Funcional Fase 1 (Guardar Config, Exportar, Fusionar)
     ======================================================================== */

  async function handleSaveFarmForm(event) {
    event.preventDefault();
    const fincaInput = document.getElementById('input-finca-nombre');
    const operadorInput = document.getElementById('input-operador-nombre');
    const saveBtn = document.getElementById('btn-guardar-finca');

    const fincaVal = fincaInput ? fincaInput.value.trim() : '';
    const operadorVal = operadorInput ? operadorInput.value.trim() : '';

    try {
      if (saveBtn) saveBtn.disabled = true;

      await DB.setConfigValue('finca_nombre', fincaVal);
      await DB.setConfigValue('operador_nombre', operadorVal);
      await refreshFarmIdentityAndStats();

      state.lastFincaNotice = `Datos guardados localmente en IndexedDB (${formatDateTimeLocal(state.configUpdatedAt)}).`;
      renderCurrentView(false);
      showToast('Datos de la finca guardados sin conexión.');
    } catch (err) {
      reportError(err, 'Error guardando Datos de la finca');
    } finally {
      if (saveBtn) saveBtn.disabled = false;
    }
  }

  async function createBackupExportData(extension = 'json') {
    const backupPayload = await DB.exportBackupData();
    const jsonText = JSON.stringify(backupPayload, null, 2);
    const fileName = buildBackupFileName(new Date(), extension);
    return { backupPayload, jsonText, fileName };
  }

  async function handleExportBackup() {
    const exportBtn = document.getElementById('btn-exportar-respaldo');
    try {
      if (exportBtn) exportBtn.disabled = true;

      const { backupPayload, jsonText, fileName } = await createBackupExportData('json');
      const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });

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
        // Mantener vivo el ObjectURL al menos 15 s para descargas en navegadores móviles
        setTimeout(() => {
          try {
            URL.revokeObjectURL(objectUrl);
          } catch (_e) { /* noop */ }
        }, 15000);
      }

      state.lastExportNotice = `Respaldo "${fileName}" generado (${backupPayload.meta.total_records} registros en 7 almacenes de texto; almacén "fotos" excluido).`;
      renderCurrentView(false);
      showToast('Archivo de respaldo (.json) descargado.');
    } catch (err) {
      state.lastExportNotice = '';
      reportError(err, 'Error exportando respaldo JSON');
      showToast('No se pudo exportar el respaldo.');
    } finally {
      if (exportBtn) exportBtn.disabled = false;
    }
  }

  async function handleShareBackup() {
    const shareBtn = document.getElementById('btn-compartir-respaldo');
    try {
      if (shareBtn) shareBtn.disabled = true;

      const { backupPayload, jsonText, fileName } = await createBackupExportData('txt');
      if (typeof File !== 'function' || typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
        throw new Error('Este navegador no soporta compartir archivos directamente.');
      }

      const file = new File([jsonText], fileName, { type: 'text/plain' });
      if (typeof navigator.canShare !== 'function' || !navigator.canShare({ files: [file] })) {
        throw new Error('Este dispositivo no permite compartir archivos .txt desde el navegador.');
      }

      await navigator.share({
        files: [file],
        title: 'Respaldo Hatajo'
      });

      state.lastExportNotice = `Respaldo "${fileName}" compartido (${backupPayload.meta.total_records} registros en 7 almacenes de texto; almacén "fotos" excluido).`;
      renderCurrentView(false);
      showToast('Respaldo (.txt) listo para compartir.');
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return;
      }
      state.lastExportNotice = '';
      reportError(err, 'Error compartiendo respaldo .txt');
      showToast('No se pudo compartir el respaldo.');
    } finally {
      if (shareBtn) shareBtn.disabled = false;
    }
  }

  async function executeBackupMerge(parsedPayload, options = {}) {
    const importBtn = document.getElementById('btn-importar-fusionar');
    state.lastMergeError = '';
    state.lastMergeSummary = null;

    try {
      if (importBtn) importBtn.disabled = true;

      const mergeSummary = await DB.importAndMergeBackup(parsedPayload, {
        allowFutureClock: Boolean(options && options.allowFutureClock)
      });
      await refreshFarmIdentityAndStats();
      for (let i = 0; i < registeredModules.length; i += 1) {
        const mod = registeredModules[i];
        if (mod && typeof mod.onAfterDataSync === 'function') {
          await mod.onAfterDataSync();
        }
      }

      state.lastMergeSummary = mergeSummary;
      state.lastMergeError = '';
      renderCurrentView(false);
      showToast(
        `Fusión lista: +${mergeSummary.added} agregados, ${mergeSummary.updated} actualizados, ${mergeSummary.skipped} omitidos.`
      );
    } catch (err) {
      // Error de validación o escritura: se informa claramente en la tarjeta sin corromper nada
      state.lastMergeError = err && err.message ? err.message : String(err);
      renderCurrentView(false);
      showToast('Archivo rechazado: revise el detalle en pantalla.');
    } finally {
      const currentImportBtn = document.getElementById('btn-importar-fusionar');
      if (currentImportBtn) currentImportBtn.disabled = false;
    }
  }

  async function handleImportFileSelected(event) {
    const input = event.target;
    const file = input && input.files && input.files[0] ? input.files[0] : null;
    if (!file) return;

    const importBtn = document.getElementById('btn-importar-fusionar');
    state.lastMergeError = '';
    state.lastMergeSummary = null;

    try {
      if (importBtn) importBtn.disabled = true;

      const rawText = await readFileAsText(file);
      if (!rawText || rawText.trim() === '') {
        throw new Error('El archivo seleccionado está vacío.');
      }

      let parsedPayload;
      try {
        parsedPayload = JSON.parse(rawText);
      } catch (_parseErr) {
        throw new Error('El archivo no contiene un formato JSON válido o está truncado.');
      }

      // Validar estructura e inspeccionar reloj adelantado ANTES de escribir en IndexedDB
      const validated = DB.validateBackupPayload(parsedPayload);
      const clockSkew = DB.inspectBackupClockSkew(validated);
      if (clockSkew && clockSkew.detected) {
        openConfirmModal({
          pushHistory: true,
          unwindBeforeLeave: true,
          title: 'Reloj adelantado detectado',
          message: `Se detectaron ${clockSkew.future_records_count} registro(s) con fecha/hora más de 10 minutos en el futuro (hasta ~${clockSkew.max_ahead_minutes} min adelante de este teléfono). El otro dispositivo puede tener la fecha/hora mal configurada y podría sobrescribir datos más recientes. ¿Desea fusionar de todos modos?`,
          stayLabel: 'Cancelar',
          leaveLabel: 'Fusionar de todos modos',
          onStay: () => {
            showToast('Fusión cancelada. No se modificó la base de datos.');
          },
          onLeave: () => {
            executeBackupMerge(parsedPayload, { allowFutureClock: true });
          }
        });
        return;
      }

      await executeBackupMerge(parsedPayload, { allowFutureClock: false });
    } catch (err) {
      // Error de validación o formato: se informa claramente en la tarjeta sin corromper nada
      state.lastMergeError = err && err.message ? err.message : String(err);
      renderCurrentView(false);
      showToast('Archivo rechazado: revise el detalle en pantalla.');
    } finally {
      // Limpia el input para permitir volver a elegir el mismo archivo tras corregirlo
      input.value = '';
      const currentImportBtn = document.getElementById('btn-importar-fusionar');
      if (currentImportBtn) currentImportBtn.disabled = false;
    }
  }

  function bindDynamicViewEvents() {
    const outlet = document.getElementById('view-outlet');
    const mod = resolveModuleForView(state.currentView);
    if (mod) {
      mod.bindViewEvents(state.currentView, state.currentParams);
      return;
    }

    const farmForm = document.getElementById('form-datos-finca');
    if (farmForm) {
      farmForm.addEventListener('submit', handleSaveFarmForm);
    }

    const exportBtn = document.getElementById('btn-exportar-respaldo');
    if (exportBtn) {
      exportBtn.addEventListener('click', handleExportBackup);
    }

    const shareBtn = document.getElementById('btn-compartir-respaldo');
    if (shareBtn) {
      shareBtn.addEventListener('click', handleShareBackup);
    }

    const importBtn = document.getElementById('btn-importar-fusionar');
    const fileInput = document.getElementById('input-archivo-respaldo');
    if (importBtn && fileInput) {
      importBtn.addEventListener('click', () => {
        fileInput.click();
      });
      fileInput.addEventListener('change', handleImportFileSelected);
    }

    if (
      isFotosBackupHostView(state.currentView) &&
      window.CG_FOTOS_BACKUP &&
      typeof window.CG_FOTOS_BACKUP.bindEvents === 'function'
    ) {
      window.CG_FOTOS_BACKUP.bindEvents(outlet);
    }

    const gotoBtn = document.getElementById('btn-goto-fase1');
    if (gotoBtn) {
      gotoBtn.addEventListener('click', () => {
        const target = gotoBtn.getAttribute('data-goto-view');
        if (target) navigateToView(target);
      });
    }

    if (outlet) {
      outlet.querySelectorAll('[data-theme-choice]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const choice = btn.getAttribute('data-theme-choice');
          if (choice) applyTheme(choice, { notify: true });
        });
      });

      outlet.querySelectorAll('[data-goto-view]').forEach((btn) => {
        if (btn === gotoBtn) return;
        btn.addEventListener('click', () => {
          const target = btn.getAttribute('data-goto-view');
          if (target) navigateToView(target);
        });
      });

      outlet.querySelectorAll('[data-action="inicio-new-animal"]').forEach((btn) => {
        btn.addEventListener('click', () => {
          navigateToView('hato-nuevo');
        });
      });

      outlet.querySelectorAll('[data-goto-cat]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const cat = btn.getAttribute('data-goto-cat');
          const hatoMod = getRegisteredModule('hato');
          if (cat && hatoMod && typeof hatoMod.applyCategoriaFilterAndOpenList === 'function') {
            hatoMod.applyCategoriaFilterAndOpenList(cat);
          }
        });
      });

      outlet.querySelectorAll('[data-inicio-agenda-idx]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.getAttribute('data-inicio-agenda-idx'));
          const item = (Array.isArray(state.inicioAgendaTopItems) && Number.isInteger(idx))
            ? state.inicioAgendaTopItems[idx]
            : null;
          const reproMod = getRegisteredModule('reproduccion');
          if (item && reproMod && typeof reproMod.openAgendaTarget === 'function') {
            reproMod.openAgendaTarget(item.target);
          } else {
            navigateToView('repro-agenda');
          }
        });
      });

      outlet.querySelectorAll('[data-inicio-retiro-animal]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const animalId = btn.getAttribute('data-inicio-retiro-animal');
          if (!animalId) {
            navigateToView('inicio-retiros');
            return;
          }
          const hatoMod = getRegisteredModule('hato');
          if (hatoMod && typeof hatoMod.setSelectedAnimalId === 'function') {
            hatoMod.setSelectedAnimalId(animalId, 'hato-lista', { tab: 'sanidad' });
          }
          navigateToView('hato-ficha', { params: { animalId, returnView: 'hato-lista' } });
        });
      });
    }
  }

  /* ========================================================================
     Enrutador SPA sin recarga de página
     ======================================================================== */

  function updateNavigationActiveStates() {
    const activeDef = VIEWS[state.currentView];
    const activeModule = activeDef ? activeDef.module : 'inicio';

    // Sublinks del drawer
    document.querySelectorAll('.drawer-sublink[data-view]').forEach((btn) => {
      const isMatch = btn.getAttribute('data-view') === state.currentView;
      btn.classList.toggle('is-active', isMatch);
      if (isMatch) {
        btn.setAttribute('aria-current', 'page');
      } else {
        btn.removeAttribute('aria-current');
      }
    });

    // Barra inferior fija (4 módulos: inicio, hato, repro, manejo)
    document.querySelectorAll('.bottom-nav__btn[data-bottom-module]').forEach((btn) => {
      const mod = btn.getAttribute('data-bottom-module');
      const isMatch = mod === activeModule;
      btn.classList.toggle('is-active', isMatch);
      if (isMatch) {
        btn.setAttribute('aria-current', 'page');
      } else {
        btn.removeAttribute('aria-current');
      }
    });
  }

  function renderCurrentView(scrollToTop = true) {
    const outlet = document.getElementById('view-outlet');
    const mainContainer = document.getElementById('app-main');
    const subnavStrip = document.getElementById('module-subnav');
    if (!outlet) return;

    const viewDef = VIEWS[state.currentView] || VIEWS['inicio-alertas'];
    const isInicioDashboard = state.currentView === 'inicio-alertas';
    const nextModule = resolveModuleForView(state.currentView);

    if (activeModule && activeModule !== nextModule && typeof activeModule.teardown === 'function') {
      try {
        activeModule.teardown(state.currentView);
      } catch (err) {
        reportError(err, `Error cerrando módulo "${activeModule.id}"`);
      }
    }
    if (
      isFotosBackupHostView(lastRenderedView) &&
      lastRenderedView !== state.currentView &&
      window.CG_FOTOS_BACKUP &&
      typeof window.CG_FOTOS_BACKUP.teardown === 'function'
    ) {
      try {
        window.CG_FOTOS_BACKUP.teardown(state.currentView);
      } catch (err) {
        reportError(err, 'Error cerrando respaldo de fotos');
      }
    }
    activeModule = nextModule || null;
    lastRenderedView = state.currentView;

    if (mainContainer) {
      const nextMainClass = viewDef.mainClass || '';
      if (activeMainExtraClass && activeMainExtraClass !== nextMainClass) {
        mainContainer.classList.remove(activeMainExtraClass);
      }
      if (nextMainClass) {
        mainContainer.classList.add(nextMainClass);
      }
      activeMainExtraClass = nextMainClass;
    }

    if (subnavStrip) {
      if (isInicioDashboard || Boolean(viewDef.hideSubnav)) {
        subnavStrip.innerHTML = '';
        subnavStrip.hidden = true;
      } else {
        subnavStrip.hidden = false;
        renderSubnavStrip(viewDef.module);
      }
    }

    if (isInicioDashboard) {
      outlet.innerHTML = renderInicioDashboardView();
    } else if (nextModule) {
      nextModule.renderView(state.currentView, state.currentParams);
    } else if (state.currentView === 'reportes-copias') {
      outlet.innerHTML = renderCopiasView();
      refreshStoragePersistenceStatus();
    } else if (state.currentView === 'reportes-fusionar') {
      outlet.innerHTML = renderFusionarView();
      refreshStoragePersistenceStatus();
    } else {
      outlet.innerHTML = renderPhasePlaceholderView(state.currentView);
    }

    updateHeaderIdentityDOM();
    updateNavigationActiveStates();
    syncThemeSelectorUI();
    bindDynamicViewEvents();

    const fincaSuffix = state.fincaNombre.trim() || 'Hatajo';
    document.title = `${viewDef.title} — ${fincaSuffix}`;

    if (scrollToTop) {
      window.scrollTo(0, 0);
      if (document.documentElement) document.documentElement.scrollTop = 0;
      if (document.body) document.body.scrollTop = 0;
    }
  }

  /* ========================================================================
     Historial Real, Capas Flotantes (Drawer / Lightbox / Modal) y Enrutador
     ======================================================================== */

  function normalizeViewParams(viewId, rawParams) {
    const p = rawParams && typeof rawParams === 'object' ? rawParams : {};
    const mod = resolveModuleForView(viewId);
    if (mod && typeof mod.normalizeParams === 'function') {
      return mod.normalizeParams(viewId, p);
    }
    return {};
  }

  function getCurrentViewParams(viewId, options = {}) {
    const mod = resolveModuleForView(viewId);
    if (mod && typeof mod.getCurrentParams === 'function') {
      return normalizeViewParams(viewId, mod.getCurrentParams(viewId, options));
    }
    return {};
  }

  function serializeRouteKey(viewId, params) {
    const norm = normalizeViewParams(viewId, params);
    const mod = resolveModuleForView(viewId);
    if (mod && typeof mod.serializeRouteKey === 'function') {
      return mod.serializeRouteKey(viewId, norm);
    }
    return String(viewId || '');
  }

  function buildHashForView(viewId, params) {
    const norm = normalizeViewParams(viewId, params);
    const mod = resolveModuleForView(viewId);
    if (mod && typeof mod.buildHash === 'function') {
      return mod.buildHash(viewId, norm);
    }
    return `#${viewId}`;
  }

  function createHistoryState(viewId, params, overlay = null, depth = 0, seqOverride = null) {
    return {
      __cgHistory: true,
      view: viewId,
      params: normalizeViewParams(viewId, params),
      overlay: overlay || null,
      seq: typeof seqOverride === 'number' ? seqOverride : (historySeq += 1),
      depth: typeof depth === 'number' && depth >= 0 ? depth : 0
    };
  }

  function safeReplaceState(stateObj, hashUrl) {
    try {
      if (typeof hashUrl === 'string' && hashUrl.startsWith('#')) {
        history.replaceState(stateObj, '', hashUrl);
      } else {
        history.replaceState(stateObj, '');
      }
    } catch (_e) {
      if (typeof hashUrl === 'string' && hashUrl.startsWith('#')) {
        window.location.hash = hashUrl;
      }
    }
  }

  function safePushState(stateObj, hashUrl) {
    try {
      if (typeof hashUrl === 'string' && hashUrl.startsWith('#')) {
        history.pushState(stateObj, '', hashUrl);
      } else {
        history.pushState(stateObj, '');
      }
      return true;
    } catch (_e) {
      if (typeof hashUrl === 'string' && hashUrl.startsWith('#')) {
        window.location.hash = hashUrl;
      }
      return false;
    }
  }

  function isTransientFormView(viewId) {
    return Boolean(viewId && VIEWS[viewId] && VIEWS[viewId].isForm);
  }

  function hasActiveModuleUnsavedChanges() {
    const mod = resolveModuleForView(state.currentView);
    if (mod && typeof mod.hasUnsavedChanges === 'function' && mod.hasUnsavedChanges()) {
      return true;
    }
    const fotosBackupMod = window.CG_FOTOS_BACKUP;
    if (
      isFotosBackupHostView(state.currentView) &&
      fotosBackupMod &&
      typeof fotosBackupMod.hasUnsavedChanges === 'function' &&
      fotosBackupMod.hasUnsavedChanges()
    ) {
      return true;
    }
    return false;
  }

  function discardModuleUnsavedChanges(viewId) {
    const mod = resolveModuleForView(viewId);
    if (mod && typeof mod.discardUnsavedChanges === 'function') {
      mod.discardUnsavedChanges();
    }
    const fotosBackupMod = window.CG_FOTOS_BACKUP;
    if (
      isFotosBackupHostView(viewId) &&
      fotosBackupMod &&
      typeof fotosBackupMod.discardUnsavedChanges === 'function'
    ) {
      fotosBackupMod.discardUnsavedChanges();
    }
  }

  function pushOverlay(type, closeDOMFn, options = {}) {
    const existingIdx = overlayStack.findIndex((item) => item.type === type);
    if (existingIdx >= 0) {
      if (typeof closeDOMFn === 'function') {
        overlayStack[existingIdx].closeDOM = closeDOMFn;
      }
      return overlayStack[existingIdx];
    }

    const shouldPushHistory = options.pushHistory !== false;
    let historyPushed = false;
    if (shouldPushHistory) {
      if (
        options.reuseCurrentOverlaySlot &&
        historySteps > 0 &&
        history.state &&
        history.state.__cgHistory &&
        history.state.overlay
      ) {
        safeReplaceState(createHistoryState(state.currentView, state.currentParams, type, historySteps));
        historyPushed = true;
      } else {
        const nextDepth = historySteps + 1;
        const overlayState = createHistoryState(state.currentView, state.currentParams, type, nextDepth);
        if (safePushState(overlayState)) {
          historySteps = nextDepth;
          historyPushed = true;
        }
      }
    }

    const entry = {
      type,
      closeDOM: typeof closeDOMFn === 'function' ? closeDOMFn : () => {},
      historyPushed,
      repushOnPop: Boolean(options.repushOnPop),
      repushState: options.repushState || null,
      repushHash: options.repushHash || null
    };
    overlayStack.push(entry);
    return entry;
  }

  function notifyOverlayClosed(type, options = {}) {
    const idx = overlayStack.findIndex((item) => item.type === type);
    if (idx < 0) return false;
    const [entry] = overlayStack.splice(idx, 1);

    if (
      options.syncHistory !== false &&
      entry.historyPushed &&
      historySteps > 0 &&
      history.state &&
      history.state.__cgHistory &&
      history.state.overlay === type
    ) {
      pendingHistoryTask = { type: 'overlay-sync', steps: 1 };
      try {
        history.back();
        return true;
      } catch (_e) {
        pendingHistoryTask = null;
      }
    }
    return false;
  }

  function unwindOverlayHistoryAndRun(steps, onSettled) {
    const finish = typeof onSettled === 'function' ? onSettled : () => {};
    const count = Math.min(Math.max(0, Number(steps) || 0), historySteps);
    if (count <= 0) {
      finish();
      return false;
    }

    pendingHistoryTask = { type: 'unwind-and-run', steps: count, onSettled: finish };
    try {
      if (count === 1) {
        history.back();
      } else {
        history.go(-count);
      }
      return true;
    } catch (_e) {
      pendingHistoryTask = null;
      finish();
      return false;
    }
  }

  function closeAllOverlaysSilently() {
    while (overlayStack.length > 0) {
      const entry = overlayStack.pop();
      try {
        entry.closeDOM({ silent: true, fromPopState: true });
      } catch (_e) { /* noop */ }
    }
  }

  function closeTopOverlayWithHistorySync() {
    if (overlayStack.length === 0) return;
    const top = overlayStack[overlayStack.length - 1];
    if (top.type === 'modal' && isConfirmModalOpen()) {
      closeConfirmModal('stay', { syncHistory: true });
    } else if (top.type === 'drawer' && isDrawerOpen()) {
      closeDrawer(false, { syncHistory: true });
    } else {
      let closeResult;
      try {
        closeResult = top.closeDOM({ fromPopState: false, syncHistory: true });
      } catch (_e) { /* noop */ }
      if (closeResult !== false) {
        const stillIdx = overlayStack.indexOf(top);
        if (stillIdx >= 0) {
          overlayStack.splice(stillIdx, 1);
        }
      }
    }
  }

  function isConfirmModalOpen() {
    return Boolean(confirmModalState);
  }

  function ensureConfirmModalElement() {
    let el = document.getElementById('cg-confirm-modal');
    if (el) return el;

    el = document.createElement('div');
    el.id = 'cg-confirm-modal';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-labelledby', 'cg-confirm-modal-title');
    el.setAttribute('aria-describedby', 'cg-confirm-modal-desc');
    el.hidden = true;
    el.style.cssText = [
      'position:fixed',
      'inset:0',
      'z-index:1600',
      'display:none',
      'align-items:center',
      'justify-content:center',
      'padding:16px',
      'background-color:var(--backdrop-color)'
    ].join(';');

    el.innerHTML = `
      <div class="field-card" style="width:100%;max-width:420px;margin:0;box-shadow:var(--shadow-drawer);background-color:var(--surface);border:1px solid var(--border-subtle);border-radius:var(--radius-lg);">
        <h2 id="cg-confirm-modal-title" class="field-card__title" style="color:var(--text-primary);margin:0 0 8px;">Cambios sin guardar</h2>
        <p id="cg-confirm-modal-desc" style="margin:0 0 16px;color:var(--text-secondary);font-size:0.96rem;line-height:1.45;"></p>
        <div class="btn-row" style="margin-top:0;justify-content:flex-end;">
          <button type="button" id="cg-confirm-modal-stay" class="btn btn--primary">Seguir editando</button>
          <button type="button" id="cg-confirm-modal-leave" class="btn btn--danger">Salir sin guardar</button>
        </div>
      </div>
    `;

    el.addEventListener('click', (event) => {
      if (event.target === el) {
        closeConfirmModal('stay');
      }
    });

    const stayBtn = el.querySelector('#cg-confirm-modal-stay');
    if (stayBtn) {
      stayBtn.addEventListener('click', () => closeConfirmModal('stay'));
    }

    const leaveBtn = el.querySelector('#cg-confirm-modal-leave');
    if (leaveBtn) {
      leaveBtn.addEventListener('click', () => closeConfirmModal('leave'));
    }

    document.body.appendChild(el);
    return el;
  }

  function openConfirmModal(options = {}) {
    const el = ensureConfirmModalElement();
    const titleEl = el.querySelector('#cg-confirm-modal-title');
    const descEl = el.querySelector('#cg-confirm-modal-desc');
    const stayBtn = el.querySelector('#cg-confirm-modal-stay');
    const leaveBtn = el.querySelector('#cg-confirm-modal-leave');

    if (titleEl) {
      titleEl.textContent = options.title || 'Cambios sin guardar';
    }
    if (descEl) {
      descEl.textContent = options.message || 'Tienes cambios sin guardar. ¿Quieres salir y descartarlos?';
    }
    if (stayBtn) {
      stayBtn.textContent = options.stayLabel || 'Seguir editando';
    }
    if (leaveBtn) {
      leaveBtn.textContent = options.leaveLabel || 'Salir sin guardar';
    }

    const wasOpen = Boolean(confirmModalState);
    const prevFocus = wasOpen ? confirmModalState.prevFocus : document.activeElement;
    const prevBodyOverflow = wasOpen ? confirmModalState.prevBodyOverflow : document.body.style.overflow;
    const historyPushed = options.pushHistory !== false;

    confirmModalState = {
      onLeave: typeof options.onLeave === 'function' ? options.onLeave : null,
      onStay: typeof options.onStay === 'function' ? options.onStay : null,
      prevFocus,
      prevBodyOverflow,
      historyPushed,
      unwindBeforeLeave: Boolean(options.unwindBeforeLeave)
    };

    document.body.style.overflow = 'hidden';
    el.hidden = false;
    el.style.display = 'flex';
    if (stayBtn && typeof stayBtn.focus === 'function') {
      stayBtn.focus();
    }

    const overlayEntry = pushOverlay(
      'modal',
      (opts) => closeConfirmModal('stay', Object.assign({ fromPopState: true }, opts)),
      {
        pushHistory: historyPushed,
        reuseCurrentOverlaySlot: Boolean(options.reuseCurrentOverlaySlot),
        repushOnPop: Boolean(options.repushOnPop),
        repushState: options.repushState || null,
        repushHash: options.repushHash || null
      }
    );
    confirmModalState.historyPushed = Boolean(overlayEntry && overlayEntry.historyPushed);
  }

  function closeConfirmModal(action = 'stay', options = {}) {
    if (!confirmModalState) return;
    const modalState = confirmModalState;
    confirmModalState = null;

    const el = document.getElementById('cg-confirm-modal');
    if (el) {
      el.hidden = true;
      el.style.display = 'none';
    }
    document.body.style.overflow = modalState.prevBodyOverflow || '';

    if (action === 'stay' && modalState.prevFocus && typeof modalState.prevFocus.focus === 'function') {
      try { modalState.prevFocus.focus(); } catch (_e) { /* noop */ }
    }

    if (action === 'leave') {
      const hadPushedOverlay = Boolean(
        !(options && options.fromPopState) &&
        modalState.historyPushed &&
        historySteps > 0 &&
        history.state &&
        history.state.__cgHistory &&
        history.state.overlay === 'modal'
      );
      if (!(options && options.fromPopState)) {
        notifyOverlayClosed('modal', { syncHistory: false });
      }
      const invokeLeave = () => {
        if (modalState.onLeave) {
          modalState.onLeave({ hadPushedModalHistory: hadPushedOverlay });
        }
      };
      if (modalState.unwindBeforeLeave && hadPushedOverlay) {
        unwindOverlayHistoryAndRun(1, invokeLeave);
      } else {
        invokeLeave();
      }
      return;
    }

    if (!(options && options.fromPopState)) {
      notifyOverlayClosed('modal', { syncHistory: !(options && options.syncHistory === false) });
    }
    if (!(options && options.silent) && modalState.onStay) {
      modalState.onStay();
    }
  }

  function finishCollapseToInicio(onComplete) {
    historySteps = 0;
    const inicioParams = {};
    const inicioHash = buildHashForView('inicio-alertas', inicioParams);
    safeReplaceState(createHistoryState('inicio-alertas', inicioParams, null, 0), inicioHash);
    historyTrail = [{ view: 'inicio-alertas', params: inicioParams }];
    historyInitialized = true;
    state.currentView = 'inicio-alertas';
    state.currentParams = inicioParams;
    state.lastViewByModule.inicio = 'inicio-alertas';
    renderCurrentView(true);
    if (typeof onComplete === 'function') {
      onComplete();
    }
  }

  function collapseToInicioBase(options = {}) {
    restoreRequestSeq += 1;
    closeAllOverlaysSilently();
    const onComplete = options && typeof options.onComplete === 'function' ? options.onComplete : null;
    if (historySteps > 0) {
      const stepsToBase = historySteps;
      pendingHistoryTask = { type: 'collapse-inicio', steps: stepsToBase, onComplete };
      try {
        history.go(-stepsToBase);
        return;
      } catch (_e) {
        pendingHistoryTask = null;
      }
    }
    finishCollapseToInicio(onComplete);
  }

  function leaveFormToView(viewId, nextParams, options = {}) {
    if (!isTransientFormView(viewId) && historySteps >= 1) {
      const prevEntry = historyTrail[historySteps - 1];
      if (
        prevEntry &&
        serializeRouteKey(prevEntry.view, prevEntry.params) === serializeRouteKey(viewId, nextParams)
      ) {
        if (typeof options.onComplete === 'function') {
          pendingHistoryTask = { type: 'back-to-view', steps: 1, onComplete: options.onComplete };
        }
        try {
          history.back();
          return;
        } catch (_e) {
          pendingHistoryTask = null;
        }
      }
    }
    navigateToView(viewId, Object.assign({}, options, {
      replace: true,
      skipDirtyCheck: true,
      params: nextParams
    }));
  }

  function navigateToView(viewId, options = {}) {
    const ROUTE_ALIASES = {
      'repro-iatf': { target: 'repro-celos', focus: 'iatf' },
      'inicio-iatf': { target: 'repro-celos', focus: 'iatf' },
      'inicio-partos': { target: 'repro-agenda', focus: 'partos' },
      'reportes-prenez': { target: 'repro-agenda', focus: 'kpis' },
      'inicio-retiros': { target: 'manejo-sanidad', module: 'sanidad', tab: 'retiros' },
      'manejo-lotes': { target: 'manejo-sanidad', module: 'sanidad', tab: 'jornada' },
      'manejo-calendario': { target: 'manejo-sanidad', module: 'sanidad', tab: 'historial' }
    };
    const alias = Object.prototype.hasOwnProperty.call(ROUTE_ALIASES, viewId)
      ? ROUTE_ALIASES[viewId]
      : null;
    if (alias) {
      if (alias.module === 'sanidad' && alias.tab) {
        const sanidadMod = getRegisteredModule('sanidad');
        if (state.currentView === alias.target) {
          const hadDrawerOverlayHistory = Boolean(
            isDrawerOpen() &&
            historySteps > 0 &&
            history.state &&
            history.state.__cgHistory &&
            history.state.overlay === 'drawer'
          );
          const willConfirm = Boolean(
            sanidadMod &&
            typeof sanidadMod.hasUnsavedChanges === 'function' &&
            sanidadMod.hasUnsavedChanges()
          );
          if (isDrawerOpen()) {
            closeDrawer(false, { syncHistory: !willConfirm });
          }
          if (sanidadMod && typeof sanidadMod.requestTabChange === 'function') {
            sanidadMod.requestTabChange(alias.tab, {
              reuseCurrentOverlaySlot: willConfirm && hadDrawerOverlayHistory
            });
          }
          if (typeof options.onComplete === 'function') {
            options.onComplete();
          }
          return;
        }
        const mergedSanidadOptions = Object.assign({}, options, { initialTab: alias.tab });
        navigateToView(alias.target, mergedSanidadOptions);
        return;
      }

      const userOnComplete = typeof options.onComplete === 'function' ? options.onComplete : null;
      const mergedOptions = Object.assign({}, options, {
        onComplete: () => {
          const reproMod = getRegisteredModule('reproduccion');
          if (reproMod && typeof reproMod.focusSection === 'function') {
            reproMod.focusSection(alias.focus);
          }
          if (userOnComplete) userOnComplete();
        }
      });
      navigateToView(alias.target, mergedOptions);
      return;
    }

    if (!Object.prototype.hasOwnProperty.call(VIEWS, viewId)) {
      return;
    }

    const nextParams = options.params
      ? normalizeViewParams(viewId, options.params)
      : getCurrentViewParams(viewId, { keepEditing: Boolean(options.keepEditing) });

    const prevRouteKey = serializeRouteKey(state.currentView, state.currentParams);
    const nextRouteKey = serializeRouteKey(viewId, nextParams);
    const isSameRoute = historyInitialized && prevRouteKey === nextRouteKey;

    if (!options.fromPopState) {
      // Paso A: Proteger cambios sin guardar en TODA navegación
      if (!options.skipDirtyCheck && hasActiveModuleUnsavedChanges()) {
        if (isSameRoute && !options.replace) {
          if (overlayStack.length > 0) {
            closeTopOverlayWithHistorySync();
          }
          return;
        }

        const hadDrawerOverlayHistory = Boolean(
          isDrawerOpen() &&
          historySteps > 0 &&
          history.state &&
          history.state.__cgHistory &&
          history.state.overlay === 'drawer'
        );
        if (isDrawerOpen()) {
          closeDrawer(false, { syncHistory: false });
        }
        const shouldCollapse = Boolean(options.collapseToBase && viewId === 'inicio-alertas');
        const leavingView = state.currentView;

        const confirmCopy = getActiveLeaveConfirmOptions();
        openConfirmModal({
          pushHistory: true,
          reuseCurrentOverlaySlot: hadDrawerOverlayHistory,
          unwindBeforeLeave: !shouldCollapse,
          title: confirmCopy.title,
          message: confirmCopy.message,
          stayLabel: confirmCopy.stayLabel,
          leaveLabel: confirmCopy.leaveLabel,
          onStay: () => {
            if (typeof options.onCancel === 'function') {
              options.onCancel();
            }
          },
          onLeave: () => {
            discardModuleUnsavedChanges(leavingView);
            if (shouldCollapse) {
              collapseToInicioBase({ onComplete: options.onComplete });
            } else {
              leaveFormToView(viewId, nextParams, options);
            }
          }
        });
        return;
      }

      // Paso B: Colapsar historial a la entrada base #inicio-alertas
      if (options.collapseToBase && viewId === 'inicio-alertas') {
        if (isTransientFormView(state.currentView)) {
          discardModuleUnsavedChanges(state.currentView);
        }
        if (
          state.currentView === 'inicio-alertas' &&
          historySteps === 0 &&
          overlayStack.length === 0 &&
          !options.forceRender
        ) {
          if (typeof options.onComplete === 'function') {
            options.onComplete();
          }
          return;
        }
        collapseToInicioBase({ onComplete: options.onComplete });
        return;
      }

      // Paso C: Salida limpia desde formulario transitorio sin dejar entrada fantasma
      if (isTransientFormView(state.currentView) && !options.replace && !isSameRoute) {
        const leavingView = state.currentView;
        const hadPushedHistoryOverlay = Boolean(
          historySteps > 0 &&
          history.state &&
          history.state.__cgHistory &&
          history.state.overlay
        );
        if (overlayStack.length > 0) {
          closeAllOverlaysSilently();
        }
        if (hadPushedHistoryOverlay) {
          unwindOverlayHistoryAndRun(1, () => {
            discardModuleUnsavedChanges(leavingView);
            leaveFormToView(viewId, nextParams, options);
          });
          return;
        }
        discardModuleUnsavedChanges(leavingView);
        leaveFormToView(viewId, nextParams, options);
        return;
      }

      restoreRequestSeq += 1;

      if (isSameRoute && !options.replace) {
        if (overlayStack.length > 0) {
          closeTopOverlayWithHistorySync();
        }
        if (options.forceRender) {
          renderCurrentView(options.scrollToTop !== false);
        }
        if (typeof options.onComplete === 'function') {
          options.onComplete();
        }
        return;
      }

      // Paso D: Historial normal
      const pushedOverlaysCount = overlayStack.reduce((acc, item) => acc + (item.historyPushed ? 1 : 0), 0);
      const minRemainingOverlays = options.unwindOverlays ? 0 : 1;
      if (pushedOverlaysCount > minRemainingOverlays) {
        closeAllOverlaysSilently();
        unwindOverlayHistoryAndRun(pushedOverlaysCount - minRemainingOverlays, () => {
          navigateToView(viewId, Object.assign({}, options, {
            replace: true,
            unwindOverlays: false,
            skipDirtyCheck: true,
            params: nextParams
          }));
        });
        return;
      }

      const targetMod = resolveModuleForView(viewId);
      if (targetMod && typeof targetMod.onBeforeEnter === 'function') {
        targetMod.onBeforeEnter(viewId, nextParams, options);
      }

      const hadHistoryOverlay = Boolean(history.state && history.state.__cgHistory && history.state.overlay);

      if (overlayStack.length > 0) {
        closeAllOverlaysSilently();
      }

      const targetHash = buildHashForView(viewId, nextParams);
      if (!historyInitialized) {
        historySeq = 0;
        historySteps = 0;
        safeReplaceState(createHistoryState(viewId, nextParams, null, 0, 0), targetHash);
        historyTrail = [{ view: viewId, params: nextParams }];
        historyInitialized = true;
      } else if (hadHistoryOverlay || options.replace) {
        safeReplaceState(createHistoryState(viewId, nextParams, null, historySteps), targetHash);
        historyTrail[historySteps] = { view: viewId, params: nextParams };
        historyTrail.length = historySteps + 1;
      } else {
        const nextDepth = historySteps + 1;
        if (safePushState(createHistoryState(viewId, nextParams, null, nextDepth), targetHash)) {
          historySteps = nextDepth;
        }
        historyTrail[historySteps] = { view: viewId, params: nextParams };
        historyTrail.length = historySteps + 1;
      }
    }

    // Paso E: Evitar recordar vistas transitorias o de detalle como entrada por defecto del módulo
    const viewDef = VIEWS[viewId];
    state.currentView = viewId;
    state.currentParams = nextParams;
    state.lastViewByModule[viewDef.module] = viewDef.rememberAs || viewId;

    renderCurrentView(options.scrollToTop !== false);
    if (typeof options.onComplete === 'function') {
      options.onComplete();
    }
  }

  function navigateBackOrTo(fallbackView, fallbackParams = {}, options = {}) {
    if (historySteps >= 1) {
      const targetTrailEntry = historyTrail[historySteps - 1];
      const exactMatch = Boolean(
        targetTrailEntry &&
        serializeRouteKey(targetTrailEntry.view, targetTrailEntry.params) ===
          serializeRouteKey(fallbackView, fallbackParams)
      );
      if (options.preferHistoryBack || exactMatch) {
        try {
          history.back();
          return;
        } catch (_e) { /* continuar con fallback */ }
      }
    }

    navigateToView(fallbackView, {
      replace: Boolean(options.replace),
      skipDirtyCheck: Boolean(options.skipDirtyCheck),
      params: fallbackParams
    });
  }

  async function restoreFromHistoryState(targetState, onComplete) {
    const reqId = (restoreRequestSeq += 1);
    let viewId = (targetState && typeof targetState.view === 'string' && Object.prototype.hasOwnProperty.call(VIEWS, targetState.view))
      ? targetState.view
      : 'inicio-alertas';
    let params = (targetState && targetState.params && viewId === targetState.view)
      ? normalizeViewParams(viewId, targetState.params)
      : {};

    if (targetState && typeof targetState.depth === 'number' && targetState.depth >= 0) {
      historyTrail[targetState.depth] = { view: viewId, params };
    }

    const targetMod = resolveModuleForView(viewId);
    if (targetMod && typeof targetMod.restoreRouteState === 'function') {
      const resolved = await targetMod.restoreRouteState(viewId, params);
      if (reqId !== restoreRequestSeq) return;
      if (resolved && resolved.view && Object.prototype.hasOwnProperty.call(VIEWS, resolved.view)) {
        viewId = resolved.view;
        params = resolved.params ? normalizeViewParams(viewId, resolved.params) : {};
      }
    }

    if (reqId !== restoreRequestSeq) return;
    navigateToView(viewId, { fromPopState: true, keepEditing: true, params, onComplete });
  }

  function handlePopState(event) {
    const targetState = event && event.state && event.state.__cgHistory ? event.state : null;

    // 1. Resolver tareas de historial programático (colapso a Inicio, desapilado de modal, overlay sync, back)
    if (pendingHistoryTask) {
      const task = pendingHistoryTask;
      pendingHistoryTask = null;

      if (task.type === 'collapse-inicio') {
        finishCollapseToInicio(task.onComplete);
        return;
      }

      if (targetState && typeof targetState.depth === 'number' && targetState.depth >= 0) {
        historySteps = targetState.depth;
      } else {
        historySteps = Math.max(0, historySteps - (task.steps || 1));
      }

      if (task.type === 'unwind-and-run') {
        if (typeof task.onSettled === 'function') {
          task.onSettled();
        }
        return;
      }

      if (task.type === 'overlay-sync') {
        const currentTopOverlay = overlayStack.length > 0 ? overlayStack[overlayStack.length - 1].type : null;
        if (
          targetState &&
          serializeRouteKey(targetState.view, targetState.params) ===
            serializeRouteKey(state.currentView, state.currentParams) &&
          (!targetState.overlay || targetState.overlay === currentTopOverlay)
        ) {
          return;
        }
      }

      if (task.type === 'back-to-view') {
        if (
          isTransientFormView(state.currentView) &&
          (!targetState || targetState.view !== state.currentView)
        ) {
          discardModuleUnsavedChanges(state.currentView);
        }
        restoreFromHistoryState(targetState, task.onComplete);
        return;
      }
    }

    // 2. Desapilar y cerrar solo la capa flotante superior
    if (overlayStack.length > 0) {
      const topOverlay = overlayStack.pop();
      if (topOverlay.repushOnPop && topOverlay.repushState) {
        if (safePushState(topOverlay.repushState, topOverlay.repushHash)) {
          historySteps = topOverlay.repushState.depth;
          historyTrail[historySteps] = { view: topOverlay.repushState.view, params: topOverlay.repushState.params };
        }
      } else if (targetState && typeof targetState.depth === 'number' && targetState.depth >= 0) {
        historySteps = targetState.depth;
      } else {
        historySteps = Math.max(0, historySteps - 1);
      }
      try {
        topOverlay.closeDOM({ fromPopState: true });
      } catch (_e) { /* noop */ }
      return;
    }

    // 3. Confirmación si intenta salir del módulo activo con cambios sin guardar
    if (hasActiveModuleUnsavedChanges()) {
      const currentView = state.currentView;
      const formParams = getCurrentViewParams(currentView, { keepEditing: true });
      const prevDepth = targetState && typeof targetState.depth === 'number' && targetState.depth >= 0
        ? targetState.depth
        : Math.max(0, historySteps - 1);
      const formDepth = prevDepth + 1;
      const formState = createHistoryState(currentView, formParams, null, formDepth);
      const formHash = buildHashForView(currentView, formParams);

      if (safePushState(formState, formHash)) {
        historySteps = formDepth;
        historyTrail[formDepth] = { view: currentView, params: formParams };
      }
      const confirmCopy = getActiveLeaveConfirmOptions();
      openConfirmModal({
        pushHistory: false,
        repushOnPop: true,
        repushState: formState,
        repushHash: formHash,
        title: confirmCopy.title,
        message: confirmCopy.message,
        stayLabel: confirmCopy.stayLabel,
        leaveLabel: confirmCopy.leaveLabel,
        onLeave: () => {
          discardModuleUnsavedChanges(currentView);
          history.back();
        }
      });
      return;
    }

    // 4. Sincronizar historySteps desde targetState.depth
    if (targetState && typeof targetState.depth === 'number' && targetState.depth >= 0) {
      historySteps = targetState.depth;
    } else {
      historySteps = Math.max(0, historySteps - 1);
    }

    // 5. Ignorar overlay huérfano de la misma vista
    if (
      targetState &&
      targetState.overlay &&
      serializeRouteKey(targetState.view, targetState.params) ===
        serializeRouteKey(state.currentView, state.currentParams)
    ) {
      return;
    }

    // 6. Limpiar borrador al salir de un formulario transitorio limpio con Atrás
    if (
      isTransientFormView(state.currentView) &&
      (!targetState || targetState.view !== state.currentView)
    ) {
      discardModuleUnsavedChanges(state.currentView);
    }

    // 7. Restaurar vista desde el historial
    restoreFromHistoryState(targetState);
  }

  function resolveInitialRouteFromHash() {
    const rawHash = (window.location.hash || '').replace(/^#/, '').trim();
    if (rawHash) {
      for (let i = 0; i < registeredModules.length; i += 1) {
        const mod = registeredModules[i];
        if (typeof mod.parseHash === 'function') {
          const parsed = mod.parseHash(rawHash);
          if (parsed && parsed.view && Object.prototype.hasOwnProperty.call(VIEWS, parsed.view)) {
            return {
              view: parsed.view,
              params: parsed.params ? normalizeViewParams(parsed.view, parsed.params) : {}
            };
          }
        }
      }
      if (Object.prototype.hasOwnProperty.call(VIEWS, rawHash)) {
        return { view: rawHash, params: {} };
      }
    }
    return { view: 'inicio-alertas', params: {} };
  }

  /* ========================================================================
     Inicialización Global de Eventos Fijos
     ======================================================================== */

  function bindShellEvents() {
    const openBtn = document.getElementById('btn-open-drawer');
    const closeBtn = document.getElementById('btn-close-drawer');
    const backdrop = document.getElementById('drawer-backdrop');
    const quickSearchBtn = document.getElementById('btn-quick-search');

    if (openBtn) {
      openBtn.addEventListener('click', openDrawer);
    }
    if (closeBtn) {
      closeBtn.addEventListener('click', () => closeDrawer(true));
    }
    if (backdrop) {
      backdrop.addEventListener('click', () => closeDrawer(true));
    }

    if (quickSearchBtn) {
      quickSearchBtn.addEventListener('click', () => {
        const focusSearch = () => {
          setTimeout(() => {
            const searchInput = document.getElementById('input-hato-search');
            if (searchInput && typeof searchInput.focus === 'function') {
              searchInput.focus();
            }
          }, 40);
        };
        if (state.currentView !== 'hato-lista') {
          navigateToView('hato-lista', { onComplete: focusSearch });
        } else {
          window.scrollTo({ top: 0, behavior: 'auto' });
          focusSearch();
        }
      });
    }

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        if (isConfirmModalOpen()) {
          closeConfirmModal('stay');
          return;
        }
        if (overlayStack.length > 0) {
          const top = overlayStack[overlayStack.length - 1];
          if (top.type === 'drawer') {
            closeDrawer(true);
          } else {
            closeTopOverlayWithHistorySync();
          }
          return;
        }
        if (isDrawerOpen()) {
          closeDrawer(true);
        }
      }
    });

    // Acordeón de los 5 módulos dentro del drawer
    collapseAllAccordionModules();
    document.querySelectorAll('.accordion-group[data-accordion-module]').forEach((group) => {
      const moduleId = group.getAttribute('data-accordion-module');
      const trigger = group.querySelector('.accordion-trigger');
      if (trigger && moduleId) {
        trigger.addEventListener('click', () => {
          toggleAccordionModule(moduleId);
        });
      }
    });

    // Subopciones del drawer (cierra drawer + muestra vista sin recargar)
    document.querySelectorAll('.drawer-sublink[data-view]').forEach((subBtn) => {
      subBtn.addEventListener('click', () => {
        const targetView = subBtn.getAttribute('data-view');
        if (targetView) {
          navigateToView(targetView, { collapseToBase: targetView === 'inicio-alertas' });
        }
      });
    });

    // Acceso rápido de tema de colores y edición de operador en el menú lateral
    const navDrawer = document.getElementById('nav-drawer');
    if (navDrawer) {
      navDrawer.addEventListener('click', (event) => {
        const themeBtn = event.target.closest('[data-theme-choice]');
        if (!themeBtn) return;
        const choice = themeBtn.getAttribute('data-theme-choice');
        if (choice) {
          applyTheme(choice, { notify: true });
        }
      });
    }

    const editOperatorBtn = document.getElementById('btn-drawer-edit-operator');
    if (editOperatorBtn) {
      editOperatorBtn.addEventListener('click', () => {
        navigateToView('reportes-copias', {
          onComplete: () => {
            setTimeout(() => {
              const target = state.fincaNombre.trim()
                ? document.getElementById('input-operador-nombre')
                : document.getElementById('input-finca-nombre');
              if (target && typeof target.focus === 'function') target.focus();
            }, 40);
          }
        });
      });
    }

    // Selector desplegable compacto de subsecciones del módulo actual
    const subnavStrip = document.getElementById('module-subnav');
    if (subnavStrip) {
      subnavStrip.addEventListener('change', (event) => {
        const sel = event.target.closest('#select-module-subnav');
        if (!sel) return;
        const targetView = sel.value;
        if (targetView) {
          navigateToView(targetView, {
            collapseToBase: targetView === 'inicio-alertas',
            onCancel: () => {
              sel.value = state.currentView;
            }
          });
        }
      });
    }

    // Barra inferior fija de 4 accesos (Inicio, Hato, Reproducción, Manejo)
    document.querySelectorAll('.bottom-nav__btn[data-bottom-module]').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        const modId = tabBtn.getAttribute('data-bottom-module');
        const mod = MODULES[modId];
        if (!mod) return;

        if (modId === 'inicio') {
          navigateToView('inicio-alertas', { collapseToBase: true });
          return;
        }

        const currentMod = VIEWS[state.currentView] ? VIEWS[state.currentView].module : '';
        // Si ya está en ese módulo, lleva a su vista principal; si viene de otro, restaura su última subvista
        const destinationView = currentMod === modId
          ? mod.defaultView
          : (state.lastViewByModule[modId] || mod.defaultView);

        navigateToView(destinationView);
      });
    });

    // Indicador de conexión Online / Modo offline listo
    window.addEventListener('online', () => {
      updateConnectionIndicator();
      showToast('Conexión restablecida (Online).');
    });

    window.addEventListener('offline', () => {
      updateConnectionIndicator();
      showToast('Sin internet: Modo offline listo y operando con base local.');
    });

    const connBadge = document.getElementById('connection-badge');
    if (connBadge) {
      connBadge.addEventListener('click', () => {
        const netMsg = navigator.onLine !== false ? 'Online' : 'Sin señal (Modo offline listo)';
        const swMsg = state.swReady ? 'Caché PWA activa' : 'Almacenamiento local activo';
        showToast(`${netMsg} · ${swMsg} · ${getStorageStatusLabel()} · ${DB.DB_NAME} v${DB.DB_VERSION}`);
      });
    }

    // Historial real para botón / gesto "Atrás" en Android PWA
    window.addEventListener('popstate', handlePopState);
  }

  /* ========================================================================
     Arranque Blindado
     ======================================================================== */

  function registerBuiltinModules() {
    if (window.CG_HATO) {
      const hatoMod = window.CG_HATO;

      const normalizeHatoParams = (viewName, rawParams) => {
        const p = rawParams && typeof rawParams === 'object' ? rawParams : {};
        if (viewName === 'hato-ficha') {
          return {
            animalId: p.animalId ? String(p.animalId) : null,
            returnView: p.returnView === 'hato-bajas' ? 'hato-bajas' : 'hato-lista'
          };
        }
        if (viewName === 'hato-nuevo') {
          return {
            editingAnimalId: p.editingAnimalId ? String(p.editingAnimalId) : null
          };
        }
        return {};
      };

      registerModule(Object.assign({}, hatoMod, {
        normalizeParams: normalizeHatoParams,
        getCurrentParams(viewName, options = {}) {
          if (viewName === 'hato-ficha') {
            return normalizeHatoParams('hato-ficha', {
              animalId: typeof hatoMod.getSelectedAnimalId === 'function' ? hatoMod.getSelectedAnimalId() : null,
              returnView: typeof hatoMod.getFichaReturnView === 'function' ? hatoMod.getFichaReturnView() : 'hato-lista'
            });
          }
          if (viewName === 'hato-nuevo') {
            const keepEditing = !(options && options.keepEditing === false);
            return normalizeHatoParams('hato-nuevo', {
              editingAnimalId: keepEditing && typeof hatoMod.getEditingAnimalId === 'function'
                ? hatoMod.getEditingAnimalId()
                : null
            });
          }
          return {};
        },
        serializeRouteKey(viewName, params) {
          const norm = normalizeHatoParams(viewName, params);
          if (viewName === 'hato-ficha') {
            return `hato-ficha:${norm.animalId || ''}`;
          }
          if (viewName === 'hato-nuevo') {
            return `hato-nuevo:${norm.editingAnimalId || ''}`;
          }
          return String(viewName || '');
        },
        buildHash(viewName, params) {
          const norm = normalizeHatoParams(viewName, params);
          if (viewName === 'hato-ficha' && norm.animalId) {
            return `#hato-ficha/${norm.animalId}`;
          }
          return `#${viewName}`;
        },
        parseHash(rawHash) {
          if (typeof rawHash !== 'string') return null;
          if (rawHash.startsWith('hato-ficha/')) {
            const animalId = rawHash.slice('hato-ficha/'.length).trim();
            if (animalId) {
              if (typeof hatoMod.setSelectedAnimalId === 'function') {
                hatoMod.setSelectedAnimalId(animalId, 'hato-lista');
              }
              return {
                view: 'hato-ficha',
                params: { animalId, returnView: 'hato-lista' }
              };
            }
            return { view: 'hato-lista', params: {} };
          }
          if (rawHash === 'hato-ficha') {
            return { view: 'hato-lista', params: {} };
          }
          return null;
        },
        async restoreRouteState(viewName, params) {
          const norm = normalizeHatoParams(viewName, params);
          if (viewName === 'hato-ficha') {
            if (norm.animalId) {
              if (typeof hatoMod.setSelectedAnimalId === 'function') {
                hatoMod.setSelectedAnimalId(norm.animalId, norm.returnView || 'hato-lista');
              }
              return { view: 'hato-ficha', params: norm };
            }
            return { view: 'hato-lista', params: {} };
          }
          if (viewName === 'hato-nuevo') {
            if (norm.editingAnimalId) {
              const alreadyEditingSame =
                typeof hatoMod.hasFormDraft === 'function' &&
                hatoMod.hasFormDraft() &&
                typeof hatoMod.getEditingAnimalId === 'function' &&
                hatoMod.getEditingAnimalId() === norm.editingAnimalId;
              if (!alreadyEditingSame) {
                const ok = typeof hatoMod.prepareEditMode === 'function'
                  ? await hatoMod.prepareEditMode(norm.editingAnimalId)
                  : false;
                if (!ok) {
                  return { view: 'hato-lista', params: {} };
                }
              }
            } else {
              const alreadyCreating =
                typeof hatoMod.hasFormDraft === 'function' &&
                hatoMod.hasFormDraft() &&
                typeof hatoMod.getEditingAnimalId === 'function' &&
                !hatoMod.getEditingAnimalId();
              if (!alreadyCreating && typeof hatoMod.prepareCreateMode === 'function') {
                hatoMod.prepareCreateMode();
              }
            }
            return { view: 'hato-nuevo', params: norm };
          }
          return { view: viewName, params: norm };
        }
      }));
    }

    if (window.CG_REPRODUCCION) {
      registerModule(window.CG_REPRODUCCION);
    }

    if (window.CG_PESAJES) {
      registerModule(window.CG_PESAJES);
    }

    if (window.CG_SANIDAD) {
      registerModule(window.CG_SANIDAD);
    }

    if (window.CG_POTREROS) {
      registerModule(window.CG_POTREROS);
    }

    if (window.CG_INFORMES) {
      registerModule(window.CG_INFORMES);
    }
  }

  async function bootstrap() {
    const hostApi = {
      navigateToView,
      navigateBackOrTo,
      pushOverlay,
      notifyOverlayClosed,
      openConfirmModal,
      showToast,
      reportError,
      escapeHTML,
      formatDateTimeLocal,
      refreshStats: refreshFarmIdentityAndStats,
      rerenderCurrentView: renderCurrentView
    };

    try {
      applyTheme(getSavedTheme(), { notify: false });
      bindShellEvents();
      updateConnectionIndicator();
      registerServiceWorker();
      requestPersistentStorage();
      registerBuiltinModules();

      registeredModules.forEach((mod) => {
        if (typeof mod.init === 'function') {
          mod.init(hostApi);
        }
      });
      if (window.CG_FOTOS_BACKUP && typeof window.CG_FOTOS_BACKUP.init === 'function') {
        window.CG_FOTOS_BACKUP.init(hostApi);
      }

      await DB.openDB();
      for (let i = 0; i < registeredModules.length; i += 1) {
        const mod = registeredModules[i];
        if (typeof mod.bootstrap === 'function') {
          await mod.bootstrap();
        }
      }
      await refreshFarmIdentityAndStats();

      const startRoute = resolveInitialRouteFromHash();
      navigateToView(startRoute.view, { params: startRoute.params });
    } catch (err) {
      reportError(err, 'Fallo durante el arranque inicial');
      // Aun si IndexedDB estuviera bloqueado en modo incógnito estricto, pintamos la navegación
      const fallbackRoute = resolveInitialRouteFromHash();
      state.currentView = fallbackRoute.view;
      state.currentParams = fallbackRoute.params || getCurrentViewParams(fallbackRoute.view, { keepEditing: false });
      if (!historyInitialized) {
        historySeq = 0;
        historySteps = 0;
        safeReplaceState(
          createHistoryState(fallbackRoute.view, state.currentParams, null, 0, 0),
          buildHashForView(fallbackRoute.view, state.currentParams)
        );
        historyTrail = [{ view: fallbackRoute.view, params: state.currentParams }];
        historyInitialized = true;
      }
      renderCurrentView(false);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
})();
