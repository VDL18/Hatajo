/**
 * Hatajo (Control Ganadero) — Módulo Reproducción e IA
 * Sub-pestañas: Agenda, Servicios e IA, Palpación y Partos, Termo.
 * Cero dependencias externas · ES6+ estándar · Rutas estrictamente relativas
 */
(function (global) {
  'use strict';

  const DB = global.CG_DB;
  if (!DB) {
    throw new Error('El módulo de base de datos (CG_DB) no está disponible para Reproducción.');
  }

  const TERMO = global.CG_TERMO;
  if (!TERMO) {
    throw new Error('El módulo de termo (CG_TERMO) no está disponible para Reproducción.');
  }

  /* ========================================================================
     Constantes de Dominio
     ======================================================================== */

  const TABS = Object.freeze([
    { id: 'agenda', view: 'repro-agenda', label: 'Agenda', title: 'Agenda reproductiva' },
    { id: 'servicios', view: 'repro-celos', label: 'Servicios e IA', title: 'Servicios e IA' },
    { id: 'palpacion', view: 'repro-palpaciones', label: 'Palpación y Partos', title: 'Palpación y Partos' },
    { id: 'termo', view: 'repro-termo', label: 'Termo', title: 'Termo y pajillas' }
  ]);

  const TAB_BY_ID = Object.freeze(
    TABS.reduce((acc, t) => {
      acc[t.id] = t;
      return acc;
    }, {})
  );

  const TAB_BY_VIEW = Object.freeze(
    TABS.reduce((acc, t) => {
      acc[t.view] = t;
      return acc;
    }, {})
  );

  const TIPOS = Object.freeze({
    CELO: 'celo',
    IA: 'ia',
    REPASO: 'repaso_toro',
    DIAGNOSTICO: 'diagnostico',
    PARTO: 'parto',
    ABORTO: 'aborto'
  });

  const SIGNOS_CELO = Object.freeze([
    'Se deja montar',
    'Moco cristalino',
    'Monta a otras',
    'Inquieta / brama',
    'Vulva inflamada'
  ]);

  const ESTADO_LABELS = Object.freeze({
    prenada: 'Preñada',
    en_celo: 'En celo',
    servida: 'Servida',
    en_repaso: 'En repaso',
    vacia: 'Vacía'
  });

  const GENERIC_IDENTITY_TOKENS = new Set([
    'toro', 'pajilla', 'pajillas', 'semen', 'fiv', 'ia', 'iatf',
    'de', 'del', 'la', 'las', 'el', 'los', 'un', 'una', 'con', 'por', 'sin', 'nr', 'na',
    'brahman', 'cebu', 'gyr', 'girolando', 'holstein', 'angus', 'brangus', 'nelore',
    'pardo', 'suizo', 'jersey', 'senepol', 'simmental', 'comercial', 'cruce',
    'rojo', 'blanco', 'negro', 'pinto', 'don', 'san', 'rey'
  ]);

  const REPRO_PANEL_OVERLAY_TYPE = 'repro-panel';

  /* ========================================================================
     Estado Interno y Puente con app.js
     ======================================================================== */

  let host = {
    navigateToView: () => {},
    navigateBackOrTo: (viewId, _params, opts) => host.navigateToView(viewId, opts),
    pushOverlay: () => null,
    notifyOverlayClosed: () => false,
    openConfirmModal: () => {},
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
    rerenderCurrentView: () => {}
  };

  const state = {
    loaded: false,
    activeTab: 'agenda',
    records: [],
    animals: [],
    animalsById: new Map(),
    lotesList: [],
    reproConfig: DB.normalizeReproConfig(DB.DEFAULT_REPRO_CONFIG),
    operadorNombre: '',

    // Filtros
    serviciosFilter: 'todos', // 'todos' | 'celo' | 'ia' | 'repaso_toro'
    serviciosSearch: '',
    palpFilter: 'todos', // 'todos' | 'diagnostico' | 'parto' | 'aborto'
    palpSearch: '',

    // Formulario inline / modal activo
    activePanel: null, // null | 'celo-form' | 'ia-form' | 'repaso-form' | 'cerrar-repaso' | 'diag-form' | 'parto-aborto-form' | 'config-form'
    quickReturnAnimalId: null,
    quickActionPending: false,
    closingRepasoId: null,
    formDraft: null,
    formInitialSnapshot: '',
    formError: '',
    isSaving: false,
    isDeleting: false,
    femalePickerQuery: '',

    // Avisos transitorios
    notice: ''
  };

  let serviciosSearchTimer = null;
  let palpSearchTimer = null;
  let boundMainRoot = null;
  let currentOutlet = null;
  let hasHostRouter = false;

  /* ========================================================================
     Utilidades Puras (Fechas Locales y Normalización de Texto)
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

  function normalizeIdentityToken(str) {
    return String(str === null || typeof str === 'undefined' ? '' : str)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/#/g, ' ')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .replace(/\s+/g, ' ');
  }

  function getTodayLocalISO(now = new Date()) {
    const dt = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function getCurrentLocalFranja(now = new Date()) {
    const dt = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
    return dt.getHours() < 12 ? 'AM' : 'PM';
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

  function addCalendarDays(isoDate, deltaDays) {
    const parts = parseLocalDateParts(isoDate);
    if (!parts) return '';
    const offset = Number.isFinite(Number(deltaDays)) ? Math.trunc(Number(deltaDays)) : 0;
    const dt = new Date(Date.UTC(parts.y, parts.m - 1, parts.d + offset));
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function formatDateDisplay(isoDate) {
    const parts = parseLocalDateParts(isoDate);
    if (!parts) return isoDate ? String(isoDate) : 'Sin fecha';
    const dt = new Date(parts.y, parts.m - 1, parts.d);
    return dt.toLocaleDateString('es-CO', {
      year: 'numeric',
      month: 'short',
      day: '2-digit'
    });
  }

  function formatDateShort(isoDate) {
    const parts = parseLocalDateParts(isoDate);
    if (!parts) return isoDate ? String(isoDate) : '—';
    const dt = new Date(parts.y, parts.m - 1, parts.d);
    return dt.toLocaleDateString('es-CO', {
      month: 'short',
      day: '2-digit'
    });
  }

  function compareEventsAsc(a, b) {
    const fa = String(a && a.fecha ? a.fecha : '');
    const fb = String(b && b.fecha ? b.fecha : '');
    if (fa !== fb) return fa.localeCompare(fb);
    const ca = String(a && a.created_at ? a.created_at : '');
    const cb = String(b && b.created_at ? b.created_at : '');
    if (ca !== cb) return ca.localeCompare(cb);
    return String(a && a.id ? a.id : '').localeCompare(String(b && b.id ? b.id : ''));
  }

  function isActiveAnimal(animal) {
    return Boolean(animal && animal.deleted !== true && (animal.estado || 'Activo') === 'Activo');
  }

  function isFemale(animal) {
    return Boolean(animal && animal.sexo === 'Hembra');
  }

  function isMale(animal) {
    return Boolean(animal && animal.sexo === 'Macho');
  }

  function formatAnimalLabel(animal) {
    if (!animal) return 'Animal no encontrado';
    const name = animal.nombre ? ` ${animal.nombre}` : '';
    return `#${animal.chapeta || 'S/N'}${name}`;
  }

  function normalizeDiagResult(raw) {
    const n = normalizeSearchText(raw);
    if (n === 'prenada' || n === 'preñada' || n === 'positivo' || n === 'positiva') return 'prenada';
    if (n === 'vacia' || n === 'vacía' || n === 'negativo' || n === 'negativa') return 'vacia';
    return '';
  }

  function isDiagPositivo(event) {
    return Boolean(event && event.tipo === TIPOS.DIAGNOSTICO && normalizeDiagResult(event.resultado) === 'prenada');
  }

  function isDiagVacio(event) {
    return Boolean(event && event.tipo === TIPOS.DIAGNOSTICO && normalizeDiagResult(event.resultado) === 'vacia');
  }

  function isRepasoActivo(repaso, todayISO) {
    if (!repaso || repaso.deleted === true || repaso.tipo !== TIPOS.REPASO) return false;
    const salida = typeof repaso.fecha_salida === 'string' ? repaso.fecha_salida.trim() : '';
    if (!salida) return true;
    const today = (typeof todayISO === 'string' && parseLocalDateParts(todayISO))
      ? todayISO.trim()
      : getTodayLocalISO();
    return salida > today;
  }

  /* ========================================================================
     Regla AM/PM (función pura)
     ======================================================================== */

  function computeAmPmWindow(fecha, franja, todayISO, nowFranja) {
    if (!parseLocalDateParts(fecha)) return null;
    const fr = String(franja || '').toUpperCase() === 'PM' ? 'PM' : 'AM';
    const today = (typeof todayISO === 'string' && parseLocalDateParts(todayISO))
      ? todayISO.trim()
      : getTodayLocalISO();
    const currFranja = (String(nowFranja || '').toUpperCase() === 'PM' || String(nowFranja || '').toUpperCase() === 'AM')
      ? String(nowFranja).toUpperCase()
      : getCurrentLocalFranja();

    const targetFecha = fr === 'AM' ? fecha : addCalendarDays(fecha, 1);
    const targetFranja = fr === 'AM' ? 'PM' : 'AM';

    let status = 'proxima';
    if (targetFecha < today || (targetFecha === today && targetFranja === 'AM' && currFranja === 'PM')) {
      status = 'vencida';
    } else if (targetFecha === today) {
      status = 'activa';
    }

    const dayLabel = fr === 'AM' ? 'mismo día' : 'día siguiente';
    const summaryText = `IA sugerida: ${targetFranja} del ${formatDateDisplay(targetFecha)} (${dayLabel})`;

    return {
      celoFecha: fecha,
      celoFranja: fr,
      targetFecha,
      targetFranja,
      status,
      label: `${targetFranja} · ${formatDateShort(targetFecha)}`,
      summaryText
    };
  }

  /* ========================================================================
     Estado Reproductivo Derivado (función pura)
     ======================================================================== */

  function getEventsForFemale(animalId, reproRecords) {
    if (!animalId || !Array.isArray(reproRecords)) return [];
    const matched = [];
    for (let i = 0; i < reproRecords.length; i += 1) {
      const rec = reproRecords[i];
      if (!rec || rec.deleted === true) continue;
      if (rec.tipo === TIPOS.REPASO) {
        if (Array.isArray(rec.hembras_expuestas_ids) && rec.hembras_expuestas_ids.includes(animalId)) {
          matched.push(rec);
        }
      } else if (rec.animal_id === animalId) {
        matched.push(rec);
      }
    }
    matched.sort(compareEventsAsc);
    return matched;
  }

  function getLatestPartoBefore(events, targetDate) {
    if (!Array.isArray(events)) return null;
    const limit = (typeof targetDate === 'string' && parseLocalDateParts(targetDate)) ? targetDate.trim() : null;
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const e = events[i];
      if (!e || e.deleted === true || e.tipo !== TIPOS.PARTO) continue;
      if (!limit || String(e.fecha || '') <= limit) {
        return e;
      }
    }
    return null;
  }

  function deriveFemaleReproState(animalId, reproRecords, reproConfig, todayISO, nowFranja) {
    const cfg = DB.normalizeReproConfig(reproConfig);
    const today = (typeof todayISO === 'string' && parseLocalDateParts(todayISO))
      ? todayISO.trim()
      : getTodayLocalISO();
    const currFranja = (String(nowFranja || '').toUpperCase() === 'PM' || String(nowFranja || '').toUpperCase() === 'AM')
      ? String(nowFranja).toUpperCase()
      : getCurrentLocalFranja();
    const yesterday = addCalendarDays(today, -1);

    const events = getEventsForFemale(animalId, reproRecords);
    const activeRepasos = events.filter((e) => e.tipo === TIPOS.REPASO && isRepasoActivo(e, today));
    const enRepaso = activeRepasos.length > 0;
    const latestActiveRepaso = activeRepasos.length > 0 ? activeRepasos[activeRepasos.length - 1] : null;

    // 1. Preñada: último diagnóstico positivo sin parto, aborto ni diagnóstico vacío posterior
    let lastPosDiagIdx = -1;
    for (let i = events.length - 1; i >= 0; i -= 1) {
      if (isDiagPositivo(events[i])) {
        lastPosDiagIdx = i;
        break;
      }
    }
    let isPrenada = false;
    let activeDiag = null;
    if (lastPosDiagIdx >= 0) {
      const closedAfter = events.slice(lastPosDiagIdx + 1).some((e) => (
        e.tipo === TIPOS.PARTO ||
        e.tipo === TIPOS.ABORTO ||
        isDiagVacio(e)
      ));
      if (!closedAfter) {
        isPrenada = true;
        activeDiag = events[lastPosDiagIdx];
      }
    }

    // 2. En celo: celo de hoy o de ayer sin IA posterior
    let celoAbierto = null;
    let celoAbiertoIdx = -1;
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const e = events[i];
      if (e.tipo === TIPOS.CELO && (e.fecha === today || e.fecha === yesterday)) {
        const hasIaAfter = events.slice(i + 1).some((after) => after.tipo === TIPOS.IA);
        if (!hasIaAfter) {
          celoAbierto = e;
          celoAbiertoIdx = i;
          break;
        }
      }
    }

    // 3. Servida: IA sin celo, diagnóstico, parto o aborto posterior
    let lastIaIdx = -1;
    for (let i = events.length - 1; i >= 0; i -= 1) {
      if (events[i].tipo === TIPOS.IA) {
        lastIaIdx = i;
        break;
      }
    }
    let ultimaIaActiva = null;
    if (lastIaIdx >= 0) {
      const closedIa = events.slice(lastIaIdx + 1).some((after) => (
        after.tipo === TIPOS.CELO ||
        after.tipo === TIPOS.DIAGNOSTICO ||
        after.tipo === TIPOS.PARTO ||
        after.tipo === TIPOS.ABORTO
      ));
      if (!closedIa) {
        ultimaIaActiva = events[lastIaIdx];
      }
    }

    // Selección estricta por prioridad
    let estado = 'vacia';
    if (isPrenada) {
      estado = 'prenada';
    } else if (celoAbiertoIdx >= 0) {
      estado = 'en_celo';
    } else if (ultimaIaActiva) {
      estado = 'servida';
    } else if (enRepaso) {
      estado = 'en_repaso';
    }

    // Servicios en el ciclo actual (después del último parto o aborto)
    let lastCycleResetIdx = -1;
    for (let i = events.length - 1; i >= 0; i -= 1) {
      if (events[i].tipo === TIPOS.PARTO || events[i].tipo === TIPOS.ABORTO) {
        lastCycleResetIdx = i;
        break;
      }
    }
    const cycleEvents = lastCycleResetIdx >= 0 ? events.slice(lastCycleResetIdx + 1) : events;
    const cycleIAs = cycleEvents.filter((e) => e.tipo === TIPOS.IA);
    const totalIAs = events.filter((e) => e.tipo === TIPOS.IA).length;
    const serviciosEnCiclo = cycleIAs.length;

    // IA de referencia válida para la preñez actual (sin celo, diagnóstico vacío, parto ni aborto intermedio)
    let iaRefPrenada = null;
    if (isPrenada && lastPosDiagIdx > 0) {
      let refIaIdx = -1;
      for (let i = lastPosDiagIdx - 1; i >= 0; i -= 1) {
        if (events[i].tipo === TIPOS.IA) {
          refIaIdx = i;
          break;
        }
      }
      if (refIaIdx >= 0) {
        const closedBetween = events.slice(refIaIdx + 1, lastPosDiagIdx).some((between) => (
          between.tipo === TIPOS.CELO ||
          isDiagVacio(between) ||
          between.tipo === TIPOS.PARTO ||
          between.tipo === TIPOS.ABORTO
        ));
        if (!closedBetween) {
          iaRefPrenada = events[refIaIdx];
        }
      }
    }

    let diasDesdeServicio = null;
    if (estado === 'servida' && ultimaIaActiva) {
      diasDesdeServicio = diffCalendarDays(ultimaIaActiva.fecha, today);
    } else if (estado === 'en_repaso' && latestActiveRepaso) {
      diasDesdeServicio = diffCalendarDays(latestActiveRepaso.fecha, today);
    } else if (estado === 'prenada' && iaRefPrenada) {
      diasDesdeServicio = diffCalendarDays(iaRefPrenada.fecha, today);
    }

    // Ventana AM/PM para celo abierto
    const ventanaAmPm = (estado === 'en_celo' && celoAbierto)
      ? computeAmPmWindow(celoAbierto.fecha, celoAbierto.franja, today, currFranja)
      : null;

    // Retorno a celo 18–24 días (destacar día 21) SOLO en Servidas
    const enVentanaRetorno = Boolean(
      estado === 'servida' &&
      diasDesdeServicio !== null &&
      diasDesdeServicio >= 18 &&
      diasDesdeServicio <= 24
    );
    const diasRetorno = enVentanaRetorno ? diasDesdeServicio : null;
    const esDia21 = Boolean(enVentanaRetorno && diasDesdeServicio === 21);

    // Pendientes de diagnóstico (IA servida y/o repaso activo o cerrado sin diag/parto/aborto posterior)
    const minDiagDays = Math.min(cfg.dias_diagnostico_eco, cfg.dias_diagnostico_palp);
    let pendienteRef = null;
    if (estado !== 'prenada') {
      const candidates = [];

      if (estado === 'servida' && ultimaIaActiva) {
        const daysIa = diffCalendarDays(ultimaIaActiva.fecha, today);
        if (daysIa !== null && daysIa >= minDiagDays) {
          candidates.push({
            source: 'ia',
            event: ultimaIaActiva,
            fecha: ultimaIaActiva.fecha,
            days: daysIa
          });
        }
      }

      // Buscar último repaso (activo o cerrado) sin diagnóstico, parto o aborto posterior
      let lastRepasoIdx = -1;
      for (let i = events.length - 1; i >= 0; i -= 1) {
        if (events[i].tipo === TIPOS.REPASO) {
          lastRepasoIdx = i;
          break;
        }
      }
      if (lastRepasoIdx >= 0) {
        const closedRepaso = events.slice(lastRepasoIdx + 1).some((after) => (
          after.tipo === TIPOS.DIAGNOSTICO ||
          after.tipo === TIPOS.PARTO ||
          after.tipo === TIPOS.ABORTO
        ));
        if (!closedRepaso) {
          const repasoEv = events[lastRepasoIdx];
          const daysRep = diffCalendarDays(repasoEv.fecha, today);
          if (daysRep !== null && daysRep >= minDiagDays) {
            candidates.push({
              source: 'repaso',
              event: repasoEv,
              fecha: repasoEv.fecha,
              days: daysRep
            });
          }
        }
      }

      if (candidates.length > 0) {
        candidates.sort((x, y) => y.days - x.days);
        pendienteRef = candidates[0];
      }
    }

    const pendienteDiagnostico = Boolean(pendienteRef);
    const listaEco = Boolean(pendienteRef && pendienteRef.days >= cfg.dias_diagnostico_eco);
    const listaPalp = Boolean(pendienteRef && pendienteRef.days >= cfg.dias_diagnostico_palp);

    // Puerperio desde el último parto <= hoy
    const ultimoParto = getLatestPartoBefore(events, today);
    const diasDesdeParto = ultimoParto ? diffCalendarDays(ultimoParto.fecha, today) : null;
    const enPuerperio = Boolean(
      ultimoParto &&
      diasDesdeParto !== null &&
      diasDesdeParto >= 0 &&
      diasDesdeParto < cfg.dias_puerperio_min
    );

    // Fecha probable de parto solo si está preñada y hay referencia clara
    let fppEstimada = '';
    if (isPrenada && activeDiag) {
      if (activeDiag.dias_gestacion && Number.isFinite(Number(activeDiag.dias_gestacion))) {
        const rem = cfg.dias_gestacion_default - Math.trunc(Number(activeDiag.dias_gestacion));
        fppEstimada = addCalendarDays(activeDiag.fecha, rem);
      } else if (iaRefPrenada) {
        fppEstimada = addCalendarDays(iaRefPrenada.fecha, cfg.dias_gestacion_default);
      }
    }

    return {
      estado,
      estadoLabel: ESTADO_LABELS[estado] || 'Vacía',
      enRepaso,
      activeRepasos,
      latestActiveRepaso,
      celoAbierto,
      ventanaAmPm,
      ultimaIaActiva,
      activeDiag,
      fppEstimada,
      diasDesdeServicio,
      serviciosEnCiclo,
      totalIAs,
      enVentanaRetorno,
      diasRetorno,
      esDia21,
      pendienteDiagnostico,
      listaEco,
      listaPalp,
      pendienteRef,
      ultimoParto,
      diasDesdeParto,
      enPuerperio,
      events,
      history: events.slice().reverse()
    };
  }

  /* ========================================================================
     Identidad de Parentesco y Candados (funciones puras)
     ======================================================================== */

  function extractMeaningfulTokens(normalizedStr) {
    if (!normalizedStr) return [];
    return normalizedStr
      .split(' ')
      .filter((tok) => (
        tok &&
        !GENERIC_IDENTITY_TOKENS.has(tok) &&
        (tok.length >= 3 || /^\d{2,}$/.test(tok))
      ));
  }

  function extractNonGenericCodeTokens(normalizedStr) {
    if (!normalizedStr) return [];
    return normalizedStr
      .split(' ')
      .filter((tok) => (
        tok &&
        !GENERIC_IDENTITY_TOKENS.has(tok) &&
        (/\d/.test(tok) || tok.length >= 2)
      ));
  }

  function hasWholePhrase(haystackNorm, needleNorm) {
    if (!haystackNorm || !needleNorm) return false;
    return (` ${haystackNorm} `).includes(` ${needleNorm} `);
  }

  function valuesMatchIdentity(valA, valB, kind) {
    const aNorm = normalizeIdentityToken(valA);
    const bNorm = normalizeIdentityToken(valB);
    if (!aNorm || !bNorm) return false;

    if (kind === 'code') {
      const aTokens = extractNonGenericCodeTokens(aNorm);
      const bTokens = extractNonGenericCodeTokens(bNorm);
      if (aTokens.length === 0 || bTokens.length === 0) return false;

      const aClean = aTokens.join(' ');
      const bClean = bTokens.join(' ');
      if (aClean === bClean) return true;

      const aCompact = aClean.replace(/\s+/g, '');
      const bCompact = bClean.replace(/\s+/g, '');
      if (aCompact.length >= 2 && aCompact === bCompact) return true;

      if ((bCompact.length >= 2 || /^\d+$/.test(bCompact)) && hasWholePhrase(aClean, bClean)) return true;
      if ((aCompact.length >= 2 || /^\d+$/.test(aCompact)) && hasWholePhrase(bClean, aClean)) return true;

      const numA = aTokens.filter((t) => /^\d{3,}$/.test(t));
      const numB = bTokens.filter((t) => /^\d{3,}$/.test(t));
      if (numA.length > 0 && numB.length > 0 && numA.some((n) => numB.includes(n))) {
        return true;
      }
      return false;
    }

    // Para nombres o texto libre
    const aMeaningful = extractMeaningfulTokens(aNorm);
    const bMeaningful = extractMeaningfulTokens(bNorm);
    if (aMeaningful.length === 0 || bMeaningful.length === 0) return false;

    const aClean = aMeaningful.join(' ');
    const bClean = bMeaningful.join(' ');
    if (aClean === bClean) return true;
    if (hasWholePhrase(bClean, aClean) || hasWholePhrase(aClean, bClean)) return true;
    return aMeaningful.some((tok) => bMeaningful.includes(tok));
  }

  function getFatherDescriptors(animal, animalsById) {
    const descriptors = [];
    let hasPadreIdValid = false;
    let hasPadreTexto = false;
    let hasGenericOnlyFatherText = false;
    if (!animal) {
      return {
        descriptors,
        hasPadreIdValid,
        hasPadreTexto,
        hasGenericOnlyFatherText,
        hasAnyFather: false
      };
    }

    const padreId = String(animal.padre_id || '').trim();
    if (padreId && animalsById && typeof animalsById.get === 'function') {
      const father = animalsById.get(padreId);
      if (father) {
        hasPadreIdValid = true;
        if (String(father.chapeta || '').trim()) {
          descriptors.push({ value: String(father.chapeta).trim(), kind: 'code', source: 'padre_id' });
        }
        if (String(father.nombre || '').trim()) {
          descriptors.push({ value: String(father.nombre).trim(), kind: 'name', source: 'padre_id' });
        }
      }
    }

    const padreLibre = String(animal.padre || '').trim();
    if (padreLibre && (!hasPadreIdValid || descriptors.length === 0)) {
      const pNorm = normalizeIdentityToken(padreLibre);
      const meaningful = extractMeaningfulTokens(pNorm);
      const codeTokens = extractNonGenericCodeTokens(pNorm);
      if (meaningful.length > 0 || codeTokens.length > 0) {
        hasPadreTexto = true;
        descriptors.push({ value: padreLibre, kind: 'name', source: 'padre_texto' });
        if (meaningful.length === 0 && codeTokens.length > 0) {
          descriptors.push({ value: padreLibre, kind: 'code', source: 'padre_texto' });
        }
      } else {
        hasGenericOnlyFatherText = true;
      }
    }

    return {
      descriptors,
      hasPadreIdValid,
      hasPadreTexto,
      hasGenericOnlyFatherText,
      hasAnyFather: hasPadreIdValid || hasPadreTexto
    };
  }

  function getSemenDescriptors(semenLote) {
    const descriptors = [];
    if (!semenLote) return descriptors;
    const codigo = String(semenLote.toro_codigo || '').trim();
    const nombre = String(semenLote.toro_nombre || '').trim();
    if (codigo) {
      descriptors.push({ value: codigo, kind: 'code' });
    }
    if (nombre) {
      descriptors.push({ value: nombre, kind: 'name' });
    }
    return descriptors;
  }

  function doesFatherMatchSemen(animal, semenLote, animalsById) {
    const fatherInfo = getFatherDescriptors(animal, animalsById);
    const semenDesc = getSemenDescriptors(semenLote);
    if (fatherInfo.descriptors.length === 0 || semenDesc.length === 0) {
      return { matched: false, detail: '' };
    }

    for (let i = 0; i < fatherInfo.descriptors.length; i += 1) {
      const fd = fatherInfo.descriptors[i];
      for (let j = 0; j < semenDesc.length; j += 1) {
        const sd = semenDesc[j];
        const cmpKind = (fd.kind === 'code' || sd.kind === 'code') ? 'code' : 'name';
        if (valuesMatchIdentity(fd.value, sd.value, cmpKind)) {
          return {
            matched: true,
            detail: fd.source === 'padre_id' ? 'vía ficha del padre' : 'vía texto de padre'
          };
        }
      }
    }
    return { matched: false, detail: '' };
  }

  function doesTextMatchAnimal(freeText, animal) {
    const text = String(freeText || '').trim();
    if (!text || !animal) return false;
    const chapeta = String(animal.chapeta || '').trim();
    const nombre = String(animal.nombre || '').trim();
    if (chapeta && valuesMatchIdentity(text, chapeta, 'code')) return true;
    if (nombre && valuesMatchIdentity(text, nombre, 'name')) return true;
    return false;
  }

  function doFathersMatch(animalA, animalB, animalsById) {
    if (!animalA || !animalB) return false;
    const pidA = String(animalA.padre_id || '').trim();
    const pidB = String(animalB.padre_id || '').trim();
    if (pidA && pidB && pidA === pidB) return true;
    const hasLinkedA = Boolean(pidA && animalsById && typeof animalsById.has === 'function' && animalsById.has(pidA));
    const hasLinkedB = Boolean(pidB && animalsById && typeof animalsById.has === 'function' && animalsById.has(pidB));
    if (hasLinkedA && hasLinkedB) return false;

    const descA = getFatherDescriptors(animalA, animalsById).descriptors;
    const descB = getFatherDescriptors(animalB, animalsById).descriptors;
    if (descA.length === 0 || descB.length === 0) return false;

    for (let i = 0; i < descA.length; i += 1) {
      for (let j = 0; j < descB.length; j += 1) {
        const cmpKind = (descA[i].kind === 'code' || descB[j].kind === 'code') ? 'code' : 'name';
        if (valuesMatchIdentity(descA[i].value, descB[j].value, cmpKind)) {
          return true;
        }
      }
    }
    return false;
  }

  function evaluateReproLocks(context) {
    const ctx = context && typeof context === 'object' ? context : {};
    const kind = String(ctx.kind || '').trim();
    const cfg = DB.normalizeReproConfig(ctx.reproConfig);
    const today = (typeof ctx.todayISO === 'string' && parseLocalDateParts(ctx.todayISO))
      ? ctx.todayISO.trim()
      : getTodayLocalISO();
    const refFecha = (typeof ctx.eventFecha === 'string' && parseLocalDateParts(ctx.eventFecha))
      ? ctx.eventFecha.trim()
      : today;
    const animalsById = ctx.animalsById instanceof Map ? ctx.animalsById : new Map();
    const reproRecords = Array.isArray(ctx.reproRecords) ? ctx.reproRecords : [];

    const locks = [];
    const addLock = (id, level, title, message) => {
      locks.push({
        id,
        level,
        requiresConfirm: level === 'red',
        blocksSave: level === 'block',
        title,
        message
      });
    };

    if (kind === TIPOS.CELO || kind === TIPOS.IA) {
      const female = ctx.female || null;
      if (female) {
        const derived = deriveFemaleReproState(female.id, reproRecords, cfg, today);

        // Candado 5: Celo o IA en Preñada (ROJA, exige confirmación)
        if (derived.estado === 'prenada') {
          addLock(
            'prenada',
            'red',
            'Hembra registrada como Preñada',
            `${formatAnimalLabel(female)} figura como Preñada${derived.activeDiag ? ` desde el diagnóstico del ${formatDateDisplay(derived.activeDiag.fecha)}` : ''}. ¿Confirma registrar este evento de ${kind === TIPOS.CELO ? 'celo' : 'IA'}?`
          );
        }

        // Candado 6: Puerperio (AMARILLA)
        const partoRef = getLatestPartoBefore(derived.events, refFecha);
        if (partoRef) {
          const daysPostParto = diffCalendarDays(partoRef.fecha, refFecha);
          if (daysPostParto !== null && daysPostParto >= 0 && daysPostParto < cfg.dias_puerperio_min) {
            addLock(
              'puerperio',
              'yellow',
              'En puerperio',
              `${formatAnimalLabel(female)} tiene ${daysPostParto} día(s) desde el parto (${formatDateDisplay(partoRef.fecha)}), menos del mínimo de ${cfg.dias_puerperio_min} días.`
            );
          }
        }
      }

      if (kind === TIPOS.IA) {
        const semenLote = ctx.semenLote || null;
        const pajillasUsadas = Number(ctx.pajillasUsadas) === 2 ? 2 : 1;
        const currentStock = Number.isFinite(Number(ctx.currentStock)) ? Math.trunc(Number(ctx.currentStock)) : 0;

        // Candado 7: Stock menor que pajillas_usadas (BLOQUEO)
        if (semenLote && currentStock < pajillasUsadas) {
          addLock(
            'stock_insuficiente',
            'block',
            'Stock insuficiente en el termo',
            `El lote "${semenLote.toro_nombre || 'Sin nombre'}" solo tiene ${currentStock} pajilla(s) disponible(s) y se requieren ${pajillasUsadas}.`
          );
        }

        if (female && semenLote) {
          // Candado 1: Padre × Hija (ROJA, exige confirmación)
          const fatherMatch = doesFatherMatchSemen(female, semenLote, animalsById);
          if (fatherMatch.matched) {
            addLock(
              'padre_hija',
              'red',
              'Posible cruce Padre × Hija',
              `El toro de la pajilla ("${semenLote.toro_nombre || semenLote.toro_codigo || ''}") coincide con el padre de ${formatAnimalLabel(female)} (${fatherMatch.detail}). Confirme solo si desea asumir esta consanguinidad.`
            );
          }

          // Candado 2: Abuelo materno × Nieta (AMARILLA)
          const madreId = String(female.madre_id || '').trim();
          const mother = madreId ? (animalsById.get(madreId) || null) : null;
          if (mother) {
            const grandFatherMatch = doesFatherMatchSemen(mother, semenLote, animalsById);
            if (grandFatherMatch.matched) {
              addLock(
                'abuelo_nieta',
                'yellow',
                'Posible cruce Abuelo materno × Nieta',
                `La madre ${formatAnimalLabel(mother)} tiene registrado como padre al toro "${semenLote.toro_nombre || semenLote.toro_codigo || ''}" (${grandFatherMatch.detail}).`
              );
            }
          }
        }

        // Candado 3: Padre sin registrar o madre solo texto -> nota obligatoria
        if (female) {
          const fatherInfo = getFatherDescriptors(female, animalsById);
          const madreId = String(female.madre_id || '').trim();
          const motherLinked = Boolean(madreId && animalsById.has(madreId));
          const motherTextOnly = !motherLinked && Boolean(String(female.madre || '').trim());
          const motherObj = motherLinked ? animalsById.get(madreId) : null;
          const motherFatherInfo = motherObj ? getFatherDescriptors(motherObj, animalsById) : null;

          const missingReasons = [];
          if (!fatherInfo.hasAnyFather) {
            missingReasons.push(
              fatherInfo.hasGenericOnlyFatherText
                ? 'padre solo con referencia genérica'
                : 'padre sin registrar'
            );
          }
          if (motherTextOnly) {
            missingReasons.push('madre registrada solo como texto');
          } else if (!motherLinked) {
            missingReasons.push('madre sin ficha vinculada');
          } else if (motherFatherInfo && !motherFatherInfo.hasAnyFather) {
            missingReasons.push(
              motherFatherInfo.hasGenericOnlyFatherText
                ? 'abuelo materno solo con referencia genérica'
                : 'abuelo materno sin registrar'
            );
          }

          if (missingReasons.length > 0) {
            addLock(
              'parentesco_incompleto',
              'info',
              'Parentesco incompleto',
              `Datos incompletos (${missingReasons.join(', ')}): verifica parentesco manualmente.`
            );
          }
        }
      }
    }

    if (kind === TIPOS.REPASO) {
      const bulls = Array.isArray(ctx.bulls) ? ctx.bulls : [];
      const females = Array.isArray(ctx.females) ? ctx.females : [];

      // Candado 4: Repaso con toro propio (AMARILLA listando madre, hijas y medias hermanas paternas)
      bulls.forEach((bull) => {
        if (!bull) return;
        const madres = [];
        const hijas = [];
        const mediasHermanas = [];
        const seen = new Set();

        females.forEach((f) => {
          if (!f || f.id === bull.id) return;
          const bullMadreId = String(bull.madre_id || '').trim();
          const hasLinkedBullMadre = Boolean(bullMadreId && animalsById.has(bullMadreId));
          const isMadre = hasLinkedBullMadre
            ? bullMadreId === f.id
            : Boolean(bull.madre && doesTextMatchAnimal(bull.madre, f));
          if (isMadre) {
            madres.push(formatAnimalLabel(f));
            seen.add(f.id);
            return;
          }

          const femPadreId = String(f.padre_id || '').trim();
          const hasLinkedFemPadre = Boolean(femPadreId && animalsById.has(femPadreId));
          const isHija = hasLinkedFemPadre
            ? femPadreId === bull.id
            : Boolean(f.padre && doesTextMatchAnimal(f.padre, bull));
          if (isHija) {
            hijas.push(formatAnimalLabel(f));
            seen.add(f.id);
            return;
          }

          if (!seen.has(f.id) && doFathersMatch(bull, f, animalsById)) {
            mediasHermanas.push(formatAnimalLabel(f));
            seen.add(f.id);
          }
        });

        const parts = [];
        if (madres.length > 0) parts.push(`Madre: ${madres.join(', ')}`);
        if (hijas.length > 0) parts.push(`Hijas: ${hijas.join(', ')}`);
        if (mediasHermanas.length > 0) parts.push(`Medias hermanas paternas: ${mediasHermanas.join(', ')}`);

        if (parts.length > 0) {
          addLock(
            `repaso_parentesco_${bull.id}`,
            'yellow',
            `Posible parentesco con ${formatAnimalLabel(bull)}`,
            `${parts.join(' · ')}.`
          );
        }
      });

      // Advertencia amarilla de puerperio para hembras expuestas en repaso
      const puerperioFemales = [];
      females.forEach((f) => {
        if (!f) return;
        const evs = getEventsForFemale(f.id, reproRecords);
        const partoRef = getLatestPartoBefore(evs, refFecha);
        if (!partoRef) return;
        const daysPost = diffCalendarDays(partoRef.fecha, refFecha);
        if (daysPost !== null && daysPost >= 0 && daysPost < cfg.dias_puerperio_min) {
          puerperioFemales.push(`${formatAnimalLabel(f)} (${daysPost} d)`);
        }
      });
      if (puerperioFemales.length > 0) {
        addLock(
          'repaso_puerperio',
          'yellow',
          'Hembras en puerperio dentro del lote',
          `Menos de ${cfg.dias_puerperio_min} días desde el parto: ${puerperioFemales.join(', ')}.`
        );
      }
    }

    return {
      locks,
      hasBlock: locks.some((l) => l.level === 'block'),
      hasRed: locks.some((l) => l.level === 'red'),
      hasYellow: locks.some((l) => l.level === 'yellow'),
      hasInfo: locks.some((l) => l.level === 'info')
    };
  }

  /* ========================================================================
     Carga y Sincronización desde ControlGanaderoDB
     ======================================================================== */

  function syncAnimalsSnapshot() {
    const hato = global.CG_HATO;
    if (hato && typeof hato.getAnimals === 'function') {
      const list = hato.getAnimals() || [];
      state.animals = list;
      const byId = new Map();
      list.forEach((a) => {
        if (a && a.id) byId.set(a.id, a);
      });
      state.animalsById = byId;
      state.lotesList = typeof hato.getEffectiveLotes === 'function' ? hato.getEffectiveLotes() : [];
      return true;
    }
    return false;
  }

  async function reloadFromDB() {
    const tasks = [
      DB.getAll('reproduccion'),
      DB.ensureReproConfigSeeded(),
      DB.getConfigValue('operador_nombre', '')
    ];
    if (!syncAnimalsSnapshot()) {
      tasks.push(DB.getAll('animales'));
      tasks.push(DB.getConfigValue('lotes', []));
    }

    const results = await Promise.all(tasks);
    const rawRepro = results[0] || [];
    state.records = rawRepro.filter((r) => r && r.deleted !== true);
    state.reproConfig = DB.normalizeReproConfig(results[1]);
    state.operadorNombre = typeof results[2] === 'string' ? results[2].trim() : '';

    if (results.length > 3) {
      const rawAnimals = results[3] || [];
      state.animals = rawAnimals;
      const byId = new Map();
      rawAnimals.forEach((a) => {
        if (a && a.id) byId.set(a.id, a);
      });
      state.animalsById = byId;
      const rawLotes = Array.isArray(results[4]) ? results[4] : [];
      const seen = new Set();
      const lotes = [];
      const add = (l) => {
        const clean = String(l || '').trim();
        if (!clean) return;
        const norm = normalizeSearchText(clean);
        if (seen.has(norm)) return;
        seen.add(norm);
        lotes.push(clean);
      };
      rawLotes.forEach(add);
      rawAnimals.forEach((a) => {
        if (isActiveAnimal(a) && a.lote) add(a.lote);
      });
      state.lotesList = lotes;
    }

    state.loaded = true;
  }

  async function ensureLoaded(force = false) {
    if (!state.loaded || force) {
      await Promise.all([
        reloadFromDB(),
        typeof TERMO.reloadFromDB === 'function' ? TERMO.reloadFromDB() : Promise.resolve()
      ]);
    } else {
      syncAnimalsSnapshot();
    }
  }

  function getActiveFemales() {
    return state.animals
      .filter((a) => isActiveAnimal(a) && isFemale(a))
      .slice()
      .sort((a, b) => String(a.chapeta || '').localeCompare(String(b.chapeta || ''), 'es-CO', { numeric: true, sensitivity: 'base' }));
  }

  function getActiveBulls() {
    return state.animals
      .filter((a) => isActiveAnimal(a) && isMale(a) && a.categoria === 'Toro')
      .slice()
      .sort((a, b) => String(a.chapeta || '').localeCompare(String(b.chapeta || ''), 'es-CO', { numeric: true, sensitivity: 'base' }));
  }

  function getAllActiveMales() {
    return state.animals
      .filter((a) => isActiveAnimal(a) && isMale(a))
      .slice()
      .sort((a, b) => String(a.chapeta || '').localeCompare(String(b.chapeta || ''), 'es-CO', { numeric: true, sensitivity: 'base' }));
  }

  function getTermoLotes() {
    return typeof TERMO.getLotes === 'function' ? TERMO.getLotes() : [];
  }

  function getTermoMovimientos() {
    return typeof TERMO.getMovimientos === 'function' ? TERMO.getMovimientos() : [];
  }

  function getTermoNitrogeno() {
    return typeof TERMO.getNitrogeno === 'function' ? TERMO.getNitrogeno() : [];
  }

  /* ========================================================================
     Borradores, Dirty Check y Overlays (soporte Atrás Android)
     ======================================================================== */

  function createDraftForPanel(panel, options = {}) {
    const today = getTodayLocalISO();
    const animalId = options.animalId ? String(options.animalId) : '';

    if (panel === 'celo-form') {
      return {
        animal_id: animalId,
        fecha: today,
        franja: getCurrentLocalFranja(),
        hora: '',
        signos: [],
        signos_texto: '',
        notas: ''
      };
    }

    if (panel === 'ia-form') {
      let celoId = options.celoId ? String(options.celoId) : '';
      if (!celoId && animalId) {
        const derived = deriveFemaleReproState(animalId, state.records, state.reproConfig, today);
        if (derived.celoAbierto) {
          celoId = derived.celoAbierto.id;
        }
      }
      const lotes = getTermoLotes();
      const movs = getTermoMovimientos();
      const firstAvail = lotes.find((l) => TERMO.calculateLoteStock(l, movs) >= 1) || lotes[0] || null;
      return {
        animal_id: animalId,
        fecha: today,
        lote_pajilla_id: firstAvail ? firstAvail.id : '',
        pajillas_usadas: '1',
        inseminador: state.operadorNombre || '',
        condicion_corporal: '',
        celo_id: celoId,
        notas: ''
      };
    }

    if (panel === 'repaso-form') {
      const bullId = options.bullId ? String(options.bullId) : '';
      const bull = bullId ? state.animalsById.get(bullId) : null;
      const defaultLote = (bull && bull.lote) || state.lotesList[0] || '';
      const femInLote = getActiveFemales()
        .filter((f) => defaultLote && String(f.lote || '').trim() === defaultLote)
        .map((f) => f.id);
      return {
        lote: defaultLote,
        toro_ids: bullId ? [bullId] : [],
        fecha: today,
        fecha_salida: '',
        hembras_expuestas_ids: femInLote,
        notas: ''
      };
    }

    if (panel === 'cerrar-repaso') {
      return {
        repaso_id: options.repasoId ? String(options.repasoId) : '',
        fecha_salida: today
      };
    }

    if (panel === 'diag-form') {
      return {
        animal_id: animalId,
        fecha: today,
        metodo: 'eco',
        resultado: 'prenada',
        dias_gestacion: '',
        notas: ''
      };
    }

    if (panel === 'parto-aborto-form') {
      return {
        evento_tipo: options.eventoTipo === TIPOS.ABORTO ? TIPOS.ABORTO : TIPOS.PARTO,
        animal_id: animalId,
        fecha: today,
        notas: ''
      };
    }

    if (panel === 'config-form') {
      const cfg = DB.normalizeReproConfig(state.reproConfig);
      return {
        dias_puerperio_min: String(cfg.dias_puerperio_min),
        dias_diagnostico_eco: String(cfg.dias_diagnostico_eco),
        dias_diagnostico_palp: String(cfg.dias_diagnostico_palp),
        dias_gestacion_default: String(cfg.dias_gestacion_default)
      };
    }

    return null;
  }

  function buildSnapshot(panel, draft) {
    if (!panel || !draft) return '';
    return JSON.stringify({ panel, draft });
  }

  function syncDraftFromDOM() {
    if (!state.activePanel || !state.formDraft || typeof document === 'undefined') return;
    const d = state.formDraft;

    const val = (id) => {
      const el = document.getElementById(id);
      return el ? el.value : null;
    };

    if (state.activePanel === 'celo-form') {
      const f = val('repro-celo-fecha');
      const h = val('repro-celo-hora');
      const st = val('repro-celo-signos-texto');
      const n = val('repro-celo-notas');
      const fr = document.querySelector('input[name="repro_celo_franja"]:checked');
      if (f !== null) d.fecha = f;
      if (h !== null) d.hora = h;
      if (st !== null) d.signos_texto = st;
      if (n !== null) d.notas = n;
      if (fr) d.franja = fr.value;
      return;
    }

    if (state.activePanel === 'ia-form') {
      const f = val('repro-ia-fecha');
      const lote = val('repro-ia-lote');
      const ins = val('repro-ia-inseminador');
      const cc = val('repro-ia-cc');
      const n = val('repro-ia-notas');
      const pj = document.querySelector('input[name="repro_ia_pajillas"]:checked');
      if (f !== null) d.fecha = f;
      if (lote !== null) d.lote_pajilla_id = lote;
      if (ins !== null) d.inseminador = ins;
      if (cc !== null) d.condicion_corporal = cc;
      if (n !== null) d.notas = n;
      if (pj) d.pajillas_usadas = pj.value;
      return;
    }

    if (state.activePanel === 'repaso-form') {
      const lote = val('repro-repaso-lote');
      const f = val('repro-repaso-fecha');
      const fs = val('repro-repaso-fecha-salida');
      const n = val('repro-repaso-notas');
      if (lote !== null) d.lote = lote;
      if (f !== null) d.fecha = f;
      if (fs !== null) d.fecha_salida = fs;
      if (n !== null) d.notas = n;
      const bulls = document.querySelectorAll('input[data-repaso-bull]');
      if (bulls.length > 0) {
        d.toro_ids = Array.from(bulls).filter((cb) => cb.checked).map((cb) => cb.value);
      }
      const fems = document.querySelectorAll('input[data-repaso-female]');
      if (fems.length > 0) {
        d.hembras_expuestas_ids = Array.from(fems).filter((cb) => cb.checked).map((cb) => cb.value);
      }
      return;
    }

    if (state.activePanel === 'cerrar-repaso') {
      const fs = val('repro-cerrar-fecha');
      if (fs !== null) d.fecha_salida = fs;
      return;
    }

    if (state.activePanel === 'diag-form') {
      const f = val('repro-diag-fecha');
      const dg = val('repro-diag-dias');
      const n = val('repro-diag-notas');
      const met = document.querySelector('input[name="repro_diag_metodo"]:checked');
      const res = document.querySelector('input[name="repro_diag_resultado"]:checked');
      if (f !== null) d.fecha = f;
      if (dg !== null) d.dias_gestacion = dg;
      if (n !== null) d.notas = n;
      if (met) d.metodo = met.value;
      if (res) d.resultado = res.value;
      return;
    }

    if (state.activePanel === 'parto-aborto-form') {
      const f = val('repro-pa-fecha');
      const n = val('repro-pa-notas');
      const tp = document.querySelector('input[name="repro_pa_tipo"]:checked');
      if (f !== null) d.fecha = f;
      if (n !== null) d.notas = n;
      if (tp) d.evento_tipo = tp.value;
      return;
    }

    if (state.activePanel === 'config-form') {
      const p = val('repro-cfg-puerperio');
      const e = val('repro-cfg-eco');
      const pl = val('repro-cfg-palp');
      const g = val('repro-cfg-gestacion');
      if (p !== null) d.dias_puerperio_min = p;
      if (e !== null) d.dias_diagnostico_eco = e;
      if (pl !== null) d.dias_diagnostico_palp = pl;
      if (g !== null) d.dias_gestacion_default = g;
    }
  }

  function hasUnsavedChanges() {
    if (state.activeTab === 'termo' && typeof TERMO.hasUnsavedChanges === 'function' && TERMO.hasUnsavedChanges()) {
      return true;
    }
    if (!state.activePanel || !state.formDraft) return false;
    syncDraftFromDOM();
    return buildSnapshot(state.activePanel, state.formDraft) !== state.formInitialSnapshot;
  }

  function discardUnsavedChanges() {
    state.activePanel = null;
    state.closingRepasoId = null;
    state.formDraft = null;
    state.formInitialSnapshot = '';
    state.formError = '';
    state.femalePickerQuery = '';
    if (typeof TERMO.discardUnsavedChanges === 'function') {
      TERMO.discardUnsavedChanges();
    }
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
    const returnAnimalId = options.returnToFicha !== false ? state.quickReturnAnimalId : null;
    state.activePanel = null;
    state.closingRepasoId = null;
    state.formDraft = null;
    state.formInitialSnapshot = '';
    state.formError = '';
    state.femalePickerQuery = '';
    state.quickReturnAnimalId = null;

    if (!(options && options.fromPopState) && typeof host.notifyOverlayClosed === 'function') {
      host.notifyOverlayClosed(REPRO_PANEL_OVERLAY_TYPE, {
        syncHistory: !(options && options.syncHistory === false)
      });
    }

    if (returnAnimalId && options.skipReturn !== true) {
      host.navigateBackOrTo('hato-ficha', { animalId: returnAnimalId }, { preferHistoryBack: true, skipDirtyCheck: true });
      return;
    }

    if (!options || options.rerender !== false) {
      rerenderActiveTab();
    }
  }

  function handleOverlayClose(options = {}) {
    if (!state.activePanel) return true;
    if (options && options.silent) {
      discardUnsavedChanges();
      state.quickReturnAnimalId = null;
      return true;
    }
    const fromPopState = Boolean(options && options.fromPopState);
    if (hasUnsavedChanges()) {
      if (fromPopState && typeof host.pushOverlay === 'function') {
        host.pushOverlay(REPRO_PANEL_OVERLAY_TYPE, handleOverlayClose);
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
    const isQuick = Boolean(options.isQuick);
    state.activePanel = panel;
    state.closingRepasoId = options.repasoId || null;
    state.formError = '';
    state.notice = '';
    state.femalePickerQuery = '';
    state.formDraft = createDraftForPanel(panel, options);
    state.formInitialSnapshot = buildSnapshot(panel, state.formDraft);
    state.quickReturnAnimalId = isQuick ? (options.returnAnimalId || null) : null;

    if (!isQuick && typeof host.pushOverlay === 'function') {
      host.pushOverlay(REPRO_PANEL_OVERLAY_TYPE, handleOverlayClose);
    }

    if (options.rerender !== false) {
      rerenderActiveTab();
      focusPanelFirstInput();
    }
  }

  function focusPanelFirstInput() {
    if (typeof document === 'undefined' || !state.activePanel) return;
    setTimeout(() => {
      const targetIds = {
        'celo-form': 'repro-female-search',
        'ia-form': 'repro-female-search',
        'repaso-form': 'repro-repaso-lote',
        'cerrar-repaso': 'repro-cerrar-fecha',
        'diag-form': 'repro-female-search',
        'parto-aborto-form': 'repro-female-search',
        'config-form': 'repro-cfg-puerperio'
      };
      const el = document.getElementById(targetIds[state.activePanel] || '');
      if (el && typeof el.focus === 'function') {
        el.focus();
      }
    }, 30);
  }

  function switchTabInPlace(nextTabId) {
    if (!Object.prototype.hasOwnProperty.call(TAB_BY_ID, nextTabId)) return;
    if (state.activeTab === nextTabId) return;

    const proceed = () => {
      const tabMeta = TAB_BY_ID[nextTabId];
      if (hasHostRouter && tabMeta) {
        if (state.activeTab === 'termo' && nextTabId !== 'termo' && typeof TERMO.teardown === 'function') {
          TERMO.teardown(tabMeta.view);
        }
        state.activeTab = nextTabId;
        state.notice = '';
        state.formError = '';
        host.navigateToView(tabMeta.view, {
          replace: true,
          unwindOverlays: true,
          skipDirtyCheck: true,
          scrollToTop: false
        });
        return;
      }

      if (state.activeTab === 'termo') {
        if (typeof TERMO.closeActivePanel === 'function') {
          TERMO.closeActivePanel({ rerender: false, syncHistory: true });
        }
        if (typeof TERMO.teardown === 'function') {
          TERMO.teardown();
        }
      } else {
        closeActivePanel({ rerender: false, syncHistory: true, skipReturn: true });
      }
      state.activeTab = nextTabId;
      state.notice = '';
      state.formError = '';
      rerenderActiveTab();
    };

    if (hasUnsavedChanges()) {
      confirmDiscardIfDirty(proceed);
    } else {
      proceed();
    }
  }

  function switchTabAndOpenPanel(targetTabId, panel, panelOptions = {}) {
    const tabMeta = TAB_BY_ID[targetTabId];
    if (!tabMeta) return;
    if (hasHostRouter && state.activeTab !== targetTabId) {
      if (state.activeTab === 'termo' && targetTabId !== 'termo' && typeof TERMO.teardown === 'function') {
        TERMO.teardown(tabMeta.view);
      }
      state.activeTab = targetTabId;
      host.navigateToView(tabMeta.view, {
        replace: true,
        unwindOverlays: true,
        skipDirtyCheck: true,
        scrollToTop: false,
        onComplete: () => {
          openPanel(panel, panelOptions);
        }
      });
      return;
    }
    state.activeTab = targetTabId;
    openPanel(panel, panelOptions);
  }

  /* ========================================================================
     Agenda (función pura sobre estado actual + alertas de termo)
     ======================================================================== */

  function buildAgendaData() {
    const today = getTodayLocalISO();
    const nowFranja = getCurrentLocalFranja();
    const females = getActiveFemales();

    const ampmItems = [];
    const retornoItems = [];
    const diagItems = [];

    females.forEach((f) => {
      const derived = deriveFemaleReproState(f.id, state.records, state.reproConfig, today, nowFranja);

      if (derived.estado === 'en_celo' && derived.celoAbierto && derived.ventanaAmPm) {
        if (derived.ventanaAmPm.status === 'activa' || derived.ventanaAmPm.status === 'vencida') {
          ampmItems.push({
            animal: f,
            celo: derived.celoAbierto,
            ventana: derived.ventanaAmPm
          });
        }
      }

      if (derived.enVentanaRetorno && derived.ultimaIaActiva) {
        retornoItems.push({
          animal: f,
          ia: derived.ultimaIaActiva,
          dias: derived.diasRetorno,
          esDia21: derived.esDia21
        });
      }

      if (derived.pendienteDiagnostico && derived.pendienteRef) {
        diagItems.push({
          animal: f,
          ref: derived.pendienteRef,
          listaEco: derived.listaEco,
          listaPalp: derived.listaPalp,
          estadoLabel: derived.estadoLabel
        });
      }
    });

    ampmItems.sort((a, b) => {
      if (a.ventana.status !== b.ventana.status) return a.ventana.status === 'vencida' ? -1 : 1;
      return String(a.ventana.targetFecha).localeCompare(String(b.ventana.targetFecha));
    });
    retornoItems.sort((a, b) => {
      if (a.esDia21 !== b.esDia21) return a.esDia21 ? -1 : 1;
      return Math.abs(a.dias - 21) - Math.abs(b.dias - 21);
    });
    diagItems.sort((a, b) => b.ref.days - a.ref.days);

    // Alertas del termo
    const termoAlerts = [];
    const nitroAnalysis = TERMO.analyzeNitrogeno(getTermoNitrogeno(), state.reproConfig, today);
    if (nitroAnalysis.vacuumAlarmActive) {
      termoAlerts.push({
        level: 'danger',
        title: 'Posible pérdida de vacío en el termo',
        desc: 'Revise físicamente y registre nueva lectura con regla.'
      });
    }
    if (nitroAnalysis.latest && nitroAnalysis.measuredLowAlert) {
      termoAlerts.push({
        level: 'danger',
        title: 'Nivel de nitrógeno en mínimo o inferior',
        desc: `Última lectura real: ${Number(nitroAnalysis.latest.nivel_cm).toFixed(1)} cm.`
      });
    } else if (nitroAnalysis.latest && nitroAnalysis.estimatedLowWarning) {
      termoAlerts.push({
        level: 'warn',
        title: 'Nivel estimado bajo el mínimo',
        desc: `Estimado actual: ~${Number(nitroAnalysis.estimatedCm).toFixed(1)} cm. Verifique con regla.`
      });
    }
    if (nitroAnalysis.latest && nitroAnalysis.measurementOverdueWarning) {
      termoAlerts.push({
        level: 'warn',
        title: `Medición de nitrógeno vencida (${nitroAnalysis.daysSinceLast} d)`,
        desc: `Recomendado medir cada ${state.reproConfig.nitrogeno_dias_medicion} días.`
      });
    }

    const lotes = getTermoLotes();
    const movs = getTermoMovimientos();
    let negativeCount = 0;
    let emptyCount = 0;
    let lowCount = 0;
    lotes.forEach((l) => {
      const s = TERMO.calculateLoteStock(l, movs);
      if (s < 0) negativeCount += 1;
      else if (s === 0) emptyCount += 1;
      else if (s <= state.reproConfig.stock_bajo_umbral) lowCount += 1;
    });
    if (negativeCount > 0) {
      termoAlerts.push({
        level: 'danger',
        title: `${negativeCount} lote(s) con stock negativo`,
        desc: 'Verifique físicamente la canastilla en Termo.'
      });
    }
    if (lowCount > 0) {
      termoAlerts.push({
        level: 'warn',
        title: `${lowCount} lote(s) con stock bajo`,
        desc: `Igual o menor a ${state.reproConfig.stock_bajo_umbral} pajillas.`
      });
    }
    if (emptyCount > 0) {
      termoAlerts.push({
        level: 'warn',
        title: `${emptyCount} lote(s) agotado(s)`,
        desc: 'Sin pajillas disponibles.'
      });
    }

    const totalPending = ampmItems.length + retornoItems.length + diagItems.length + termoAlerts.length;
    return { ampmItems, retornoItems, diagItems, termoAlerts, totalPending };
  }

  /* ========================================================================
     Renderizado de Componentes Reutilizables
     ======================================================================== */

  function renderLocksHTML(evaluation) {
    if (!evaluation || !Array.isArray(evaluation.locks) || evaluation.locks.length === 0) {
      return '';
    }
    return `
      <div class="repro-locks-wrap" aria-live="polite">
        ${evaluation.locks.map((lock) => {
          const cls = lock.level === 'block'
            ? 'repro-lock repro-lock--block'
            : lock.level === 'red'
              ? 'repro-lock repro-lock--red'
              : lock.level === 'yellow'
                ? 'repro-lock repro-lock--yellow'
                : 'repro-lock repro-lock--info';
          return `
            <div class="${cls}" role="${lock.level === 'block' || lock.level === 'red' ? 'alert' : 'status'}">
              <strong class="repro-lock__title">${esc(lock.title)}</strong>
              <p class="repro-lock__msg">${esc(lock.message)}</p>
            </div>
          `;
        }).join('')}
      </div>
    `;
  }

  function renderFemalePickerHTML(selectedId) {
    const selected = selectedId ? state.animalsById.get(selectedId) : null;
    const isQuickLocked = Boolean(state.quickReturnAnimalId && selectedId === state.quickReturnAnimalId);
    if (isQuickLocked && selected) {
      return `
        <div class="form-field">
          <span class="form-label">Hembra *</span>
          <div class="repro-picker__selected">
            <div>
              <strong>${esc(formatAnimalLabel(selected))}</strong>
              <span class="form-hint" style="display:block;margin:2px 0 0;">${esc(selected.categoria || 'Hembra')}${selected.lote ? ` · ${esc(selected.lote)}` : ''}</span>
            </div>
          </div>
        </div>
      `;
    }

    const q = normalizeSearchText(state.femalePickerQuery);
    const activeFemales = getActiveFemales();
    const matches = activeFemales.filter((f) => {
      if (!q) return true;
      const hay = normalizeSearchText([f.chapeta, f.nombre, f.lote, f.categoria].filter(Boolean).join(' '));
      return hay.includes(q);
    }).slice(0, 25);

    return `
      <div class="form-field repro-picker">
        <label class="form-label" for="repro-female-search">Hembra activa *</label>
        ${selected ? `
          <div class="repro-picker__selected">
            <div>
              <strong>${esc(formatAnimalLabel(selected))}</strong>
              <span class="form-hint" style="display:block;margin:2px 0 0;">${esc(selected.categoria || 'Hembra')}${selected.lote ? ` · ${esc(selected.lote)}` : ''}</span>
            </div>
            <button type="button" class="btn btn--secondary btn--sm" data-action="repro-clear-female">Cambiar</button>
          </div>
        ` : `
          <input
            type="search"
            id="repro-female-search"
            class="form-input"
            placeholder="Buscar chapeta, nombre o lote…"
            autocomplete="off"
            value="${esc(state.femalePickerQuery)}"
          >
          <div id="repro-female-results" class="repro-picker__list" role="listbox" aria-label="Hembras activas">
            ${matches.length > 0 ? matches.map((f) => `
              <button type="button" class="repro-picker__item" data-pick-female="${esc(f.id)}" role="option">
                <span class="repro-picker__item-main"><strong>#${esc(f.chapeta)}</strong>${f.nombre ? ` · ${esc(f.nombre)}` : ''}</span>
                <span class="repro-picker__item-sub">${esc(f.categoria || 'Hembra')}${f.lote ? ` · ${esc(f.lote)}` : ''}</span>
              </button>
            `).join('') : '<p class="form-hint repro-picker__empty">Sin hembras activas coincidentes.</p>'}
          </div>
        `}
      </div>
    `;
  }

  function renderFemalePickerListOnly() {
    const q = normalizeSearchText(state.femalePickerQuery);
    const activeFemales = getActiveFemales();
    const matches = activeFemales.filter((f) => {
      if (!q) return true;
      const hay = normalizeSearchText([f.chapeta, f.nombre, f.lote, f.categoria].filter(Boolean).join(' '));
      return hay.includes(q);
    }).slice(0, 25);

    if (matches.length === 0) {
      return '<p class="form-hint repro-picker__empty">Sin hembras activas coincidentes.</p>';
    }
    return matches.map((f) => `
      <button type="button" class="repro-picker__item" data-pick-female="${esc(f.id)}" role="option">
        <span class="repro-picker__item-main"><strong>#${esc(f.chapeta)}</strong>${f.nombre ? ` · ${esc(f.nombre)}` : ''}</span>
        <span class="repro-picker__item-sub">${esc(f.categoria || 'Hembra')}${f.lote ? ` · ${esc(f.lote)}` : ''}</span>
      </button>
    `).join('');
  }

  function evaluateCurrentDraftLocks() {
    const d = state.formDraft;
    if (!d) return { locks: [], hasBlock: false, hasRed: false, hasYellow: false, hasInfo: false };
    const today = getTodayLocalISO();

    if (state.activePanel === 'celo-form') {
      const female = d.animal_id ? state.animalsById.get(d.animal_id) : null;
      return evaluateReproLocks({
        kind: TIPOS.CELO,
        female,
        eventFecha: d.fecha || today,
        animalsById: state.animalsById,
        reproRecords: state.records,
        reproConfig: state.reproConfig,
        todayISO: today
      });
    }

    if (state.activePanel === 'ia-form') {
      const female = d.animal_id ? state.animalsById.get(d.animal_id) : null;
      const lotes = getTermoLotes();
      const movs = getTermoMovimientos();
      const semenLote = lotes.find((l) => l.id === d.lote_pajilla_id) || null;
      const currentStock = semenLote ? TERMO.calculateLoteStock(semenLote, movs) : 0;
      const pajillasUsadas = Number(d.pajillas_usadas) === 2 ? 2 : 1;
      return evaluateReproLocks({
        kind: TIPOS.IA,
        female,
        semenLote,
        pajillasUsadas,
        currentStock,
        eventFecha: d.fecha || today,
        animalsById: state.animalsById,
        reproRecords: state.records,
        reproConfig: state.reproConfig,
        todayISO: today
      });
    }

    if (state.activePanel === 'repaso-form') {
      const bulls = (Array.isArray(d.toro_ids) ? d.toro_ids : [])
        .map((id) => state.animalsById.get(id))
        .filter(Boolean);
      const females = (Array.isArray(d.hembras_expuestas_ids) ? d.hembras_expuestas_ids : [])
        .map((id) => state.animalsById.get(id))
        .filter(Boolean);
      return evaluateReproLocks({
        kind: TIPOS.REPASO,
        bulls,
        females,
        eventFecha: d.fecha || today,
        animalsById: state.animalsById,
        reproRecords: state.records,
        reproConfig: state.reproConfig,
        todayISO: today
      });
    }

    return { locks: [], hasBlock: false, hasRed: false, hasYellow: false, hasInfo: false };
  }

  function renderQuickReturnBannerHTML() {
    if (!state.quickReturnAnimalId) return '';
    const animal = state.animalsById.get(state.quickReturnAnimalId);
    if (!animal) return '';
    return `
      <div class="repro-quick-return">
        <button type="button" class="btn btn--secondary btn--sm" data-action="repro-cancel-panel">
          ← Volver a ficha ${esc(formatAnimalLabel(animal))}
        </button>
      </div>
    `;
  }

  /* ========================================================================
     Renderizado de Formularios
     ======================================================================== */

  function renderActivePanelHTML() {
    if (!state.activePanel || !state.formDraft) return '';
    const d = state.formDraft;
    const today = getTodayLocalISO();
    const lockEval = evaluateCurrentDraftLocks();
    const errorHTML = state.formError
      ? `<div class="status-banner status-banner--error" role="alert" style="margin-top:0;margin-bottom:10px;">${esc(state.formError)}</div>`
      : '';

    if (state.activePanel === 'celo-form') {
      const preview = computeAmPmWindow(d.fecha || today, d.franja || 'AM', today, getCurrentLocalFranja());
      return `
        <form id="form-repro-celo" class="field-card field-card--highlight repro-form-card" novalidate>
          ${renderQuickReturnBannerHTML()}
          <h3 class="inline-panel__title">Registrar celo</h3>
          ${errorHTML}
          ${renderFemalePickerHTML(d.animal_id)}
          <div class="form-grid form-grid--two" style="margin-top:10px;">
            <div class="form-field">
              <label class="form-label" for="repro-celo-fecha">Fecha del celo *</label>
              <input type="date" id="repro-celo-fecha" class="form-input" max="${esc(today)}" value="${esc(d.fecha)}" required>
            </div>
            <div class="form-field">
              <span class="form-label">Franja *</span>
              <div class="segmented-group segmented-group--2" role="radiogroup" aria-label="Franja horaria">
                <label class="segmented-radio">
                  <input type="radio" name="repro_celo_franja" value="AM"${d.franja !== 'PM' ? ' checked' : ''}>
                  <span>AM (Mañana)</span>
                </label>
                <label class="segmented-radio">
                  <input type="radio" name="repro_celo_franja" value="PM"${d.franja === 'PM' ? ' checked' : ''}>
                  <span>PM (Tarde)</span>
                </label>
              </div>
            </div>
          </div>

          <div id="repro-ampm-preview" class="repro-ampm-preview" role="status">
            <strong>Regla AM/PM:</strong> ${esc(preview ? preview.summaryText : 'Seleccione fecha y franja.')}
          </div>

          <div id="repro-live-locks">${renderLocksHTML(lockEval)}</div>

          <div class="form-field" style="margin-top:10px;">
            <label class="form-label" for="repro-celo-hora">Hora observada (opcional)</label>
            <input type="time" id="repro-celo-hora" class="form-input" value="${esc(d.hora)}">
          </div>

          <div class="form-field" style="margin-top:10px;">
            <span class="form-label">Signos observados (opcional)</span>
            <div class="repro-signos-grid">
              ${SIGNOS_CELO.map((sig) => {
                const active = Array.isArray(d.signos) && d.signos.includes(sig);
                return `<button type="button" class="repro-signo-chip${active ? ' is-active' : ''}" data-toggle-signo="${esc(sig)}" aria-pressed="${active ? 'true' : 'false'}">${esc(sig)}</button>`;
              }).join('')}
            </div>
            <input type="text" id="repro-celo-signos-texto" class="form-input" maxlength="160" style="margin-top:6px;" placeholder="Otro signo observado…" value="${esc(d.signos_texto)}">
          </div>

          <div class="form-field" style="margin-top:10px;">
            <label class="form-label" for="repro-celo-notas">Notas (opcional)</label>
            <textarea id="repro-celo-notas" class="form-input form-textarea termo-textarea--compact" maxlength="240" placeholder="Observaciones del corral…">${esc(d.notas)}</textarea>
          </div>

          <div class="btn-row">
            <button type="submit" id="btn-save-repro-celo" class="btn btn--primary"${state.isSaving ? ' disabled' : ''}>
              ${state.isSaving ? 'Guardando…' : 'Guardar celo'}
            </button>
            <button type="button" class="btn btn--secondary" data-action="repro-cancel-panel">Cancelar</button>
          </div>
        </form>
      `;
    }

    if (state.activePanel === 'ia-form') {
      const lotes = getTermoLotes();
      const movs = getTermoMovimientos();
      const female = d.animal_id ? state.animalsById.get(d.animal_id) : null;
      const derived = female ? deriveFemaleReproState(female.id, state.records, state.reproConfig, today) : null;
      const celoVinculado = d.celo_id ? state.records.find((r) => r.id === d.celo_id && r.tipo === TIPOS.CELO) : (derived && derived.celoAbierto);

      return `
        <form id="form-repro-ia" class="field-card field-card--highlight repro-form-card" novalidate>
          ${renderQuickReturnBannerHTML()}
          <h3 class="inline-panel__title">Registrar inseminación (IA)</h3>
          <p class="form-hint">Descuenta 1 o 2 pajillas del termo en una sola transacción atómica.</p>
          ${errorHTML}
          ${renderFemalePickerHTML(d.animal_id)}

          ${celoVinculado ? `
            <div class="repro-linked-note">
              Vinculada al celo del <strong>${esc(formatDateDisplay(celoVinculado.fecha))} (${esc(celoVinculado.franja || 'AM')})</strong>
            </div>
          ` : ''}

          <div class="form-grid form-grid--two" style="margin-top:10px;">
            <div class="form-field">
              <label class="form-label" for="repro-ia-fecha">Fecha de IA *</label>
              <input type="date" id="repro-ia-fecha" class="form-input" max="${esc(today)}" value="${esc(d.fecha)}" required>
            </div>
            <div class="form-field">
              <span class="form-label">Pajillas usadas *</span>
              <div class="segmented-group segmented-group--2" role="radiogroup" aria-label="Pajillas usadas">
                <label class="segmented-radio">
                  <input type="radio" name="repro_ia_pajillas" value="1"${String(d.pajillas_usadas) !== '2' ? ' checked' : ''}>
                  <span>1 pajilla</span>
                </label>
                <label class="segmented-radio">
                  <input type="radio" name="repro_ia_pajillas" value="2"${String(d.pajillas_usadas) === '2' ? ' checked' : ''}>
                  <span>2 pajillas</span>
                </label>
              </div>
            </div>
          </div>

          <div class="form-field" style="margin-top:10px;">
            <label class="form-label" for="repro-ia-lote">Toro / lote de pajillas del termo *</label>
            ${lotes.length > 0 ? `
              <select id="repro-ia-lote" class="form-input form-select" required>
                <option value="">Seleccione un lote…</option>
                ${lotes.map((l) => {
                  const st = TERMO.calculateLoteStock(l, movs);
                  const lbl = `${l.toro_nombre || 'Sin nombre'}${l.toro_codigo ? ` (${l.toro_codigo})` : ''} · C${l.canastilla || '-'} · Stock: ${st}`;
                  return `<option value="${esc(l.id)}"${d.lote_pajilla_id === l.id ? ' selected' : ''}>${esc(lbl)}</option>`;
                }).join('')}
              </select>
            ` : `
              <div class="warning-box" role="alert">
                <strong>No hay lotes de pajillas en el termo.</strong>
                <div>Agregue primero un lote en la pestaña Termo para poder registrar inseminaciones.</div>
              </div>
            `}
          </div>

          <div id="repro-live-locks">${renderLocksHTML(lockEval)}</div>

          <div class="form-grid form-grid--two" style="margin-top:10px;">
            <div class="form-field">
              <label class="form-label" for="repro-ia-inseminador">Inseminador</label>
              <input type="text" id="repro-ia-inseminador" class="form-input" maxlength="80" placeholder="Nombre del inseminador" value="${esc(d.inseminador)}">
            </div>
            <div class="form-field">
              <label class="form-label" for="repro-ia-cc">Condición corporal (1–5, opc.)</label>
              <input type="number" id="repro-ia-cc" class="form-input" inputmode="decimal" step="0.25" min="1" max="5" placeholder="Ej. 3.5" value="${esc(d.condicion_corporal)}">
            </div>
          </div>

          <div class="form-field" style="margin-top:10px;">
            <label class="form-label" for="repro-ia-notas">Notas (opcional)</label>
            <textarea id="repro-ia-notas" class="form-input form-textarea termo-textarea--compact" maxlength="240" placeholder="Detalles de la maniobra o moco cervical…">${esc(d.notas)}</textarea>
          </div>

          <div class="btn-row">
            <button type="submit" id="btn-save-repro-ia" class="btn btn--primary"${state.isSaving || lockEval.hasBlock || lotes.length === 0 ? ' disabled' : ''}>
              ${state.isSaving ? 'Guardando…' : 'Guardar IA'}
            </button>
            <button type="button" class="btn btn--secondary" data-action="repro-cancel-panel">Cancelar</button>
          </div>
        </form>
      `;
    }

    if (state.activePanel === 'repaso-form') {
      const bulls = getActiveBulls();
      const allMales = bulls.length > 0 ? bulls : getAllActiveMales();
      const femalesInLote = getActiveFemales().filter((f) => d.lote && String(f.lote || '').trim() === d.lote);
      const lotes = state.lotesList.slice();
      if (d.lote && !lotes.includes(d.lote)) lotes.push(d.lote);

      return `
        <form id="form-repro-repaso" class="field-card field-card--highlight repro-form-card" novalidate>
          ${renderQuickReturnBannerHTML()}
          <h3 class="inline-panel__title">Registrar repaso con toro</h3>
          ${errorHTML}

          <div class="form-field">
            <label class="form-label" for="repro-repaso-lote">Lote de vacas / novillas *</label>
            <select id="repro-repaso-lote" class="form-input form-select" required>
              <option value="">Seleccione un lote…</option>
              ${lotes.map((l) => `<option value="${esc(l)}"${d.lote === l ? ' selected' : ''}>${esc(l)}</option>`).join('')}
            </select>
          </div>

          <div class="form-grid form-grid--two" style="margin-top:10px;">
            <div class="form-field">
              <label class="form-label" for="repro-repaso-fecha">Fecha de entrada *</label>
              <input type="date" id="repro-repaso-fecha" class="form-input" max="${esc(today)}" value="${esc(d.fecha)}" required>
            </div>
            <div class="form-field">
              <label class="form-label" for="repro-repaso-fecha-salida">Fecha de salida (opcional)</label>
              <input type="date" id="repro-repaso-fecha-salida" class="form-input" min="${esc(d.fecha || '')}" max="${esc(today)}" value="${esc(d.fecha_salida)}">
            </div>
          </div>

          <div class="form-field" style="margin-top:10px;">
            <span class="form-label">Toro(s) activo(s) *</span>
            ${allMales.length > 0 ? `
              <div class="bulk-list repro-check-list">
                ${allMales.map((b) => {
                  const checked = Array.isArray(d.toro_ids) && d.toro_ids.includes(b.id);
                  return `
                    <label class="bulk-row${checked ? ' is-selected' : ''}">
                      <input type="checkbox" class="bulk-row__check" data-repaso-bull="1" value="${esc(b.id)}"${checked ? ' checked' : ''}>
                      <span class="bulk-row__info">
                        <span class="bulk-row__title"><strong>${esc(formatAnimalLabel(b))}</strong></span>
                        <span class="bulk-row__sub">${esc(b.categoria || 'Macho')}${b.raza ? ` · ${esc(b.raza)}` : ''}${b.lote ? ` · ${esc(b.lote)}` : ''}</span>
                      </span>
                    </label>
                  `;
                }).join('')}
              </div>
            ` : '<p class="form-hint">No hay toros activos registrados en Hato.</p>'}
          </div>

          <div class="form-field" style="margin-top:10px;">
            <div class="repro-check-header">
              <span class="form-label" style="margin:0;">Hembras expuestas (<span id="repro-repaso-fem-count">${Array.isArray(d.hembras_expuestas_ids) ? d.hembras_expuestas_ids.length : 0}</span>)</span>
              ${femalesInLote.length > 0 ? `
                <div class="repro-mini-btns">
                  <button type="button" class="btn-link" data-action="repaso-select-all">Todas</button>
                  <button type="button" class="btn-link" data-action="repaso-select-none">Ninguna</button>
                </div>
              ` : ''}
            </div>
            <div id="repro-repaso-females-list" class="bulk-list repro-check-list">
              ${femalesInLote.length > 0 ? femalesInLote.map((f) => {
                const checked = Array.isArray(d.hembras_expuestas_ids) && d.hembras_expuestas_ids.includes(f.id);
                return `
                  <label class="bulk-row${checked ? ' is-selected' : ''}">
                    <input type="checkbox" class="bulk-row__check" data-repaso-female="1" value="${esc(f.id)}"${checked ? ' checked' : ''}>
                    <span class="bulk-row__info">
                      <span class="bulk-row__title"><strong>${esc(formatAnimalLabel(f))}</strong></span>
                      <span class="bulk-row__sub">${esc(f.categoria || 'Hembra')}${f.raza ? ` · ${esc(f.raza)}` : ''}</span>
                    </span>
                  </label>
                `;
              }).join('') : '<p class="form-hint repro-picker__empty">No hay hembras activas en este lote.</p>'}
            </div>
          </div>

          <div id="repro-live-locks">${renderLocksHTML(lockEval)}</div>

          <div class="form-field" style="margin-top:10px;">
            <label class="form-label" for="repro-repaso-notas">Notas (opcional)</label>
            <textarea id="repro-repaso-notas" class="form-input form-textarea termo-textarea--compact" maxlength="240" placeholder="Potrero o detalles del repaso…">${esc(d.notas)}</textarea>
          </div>

          <div class="btn-row">
            <button type="submit" id="btn-save-repro-repaso" class="btn btn--primary"${state.isSaving ? ' disabled' : ''}>
              ${state.isSaving ? 'Guardando…' : 'Guardar repaso'}
            </button>
            <button type="button" class="btn btn--secondary" data-action="repro-cancel-panel">Cancelar</button>
          </div>
        </form>
      `;
    }

    if (state.activePanel === 'cerrar-repaso') {
      const repaso = state.records.find((r) => r.id === (state.closingRepasoId || d.repaso_id) && r.tipo === TIPOS.REPASO);
      if (!repaso) return '';
      return `
        <form id="form-repro-cerrar-repaso" class="field-card field-card--highlight repro-form-card" novalidate>
          <h3 class="inline-panel__title">Cerrar repaso — ${esc(repaso.lote || 'Sin lote')}</h3>
          <p class="form-hint">Entrada: ${esc(formatDateDisplay(repaso.fecha))} · ${Array.isArray(repaso.hembras_expuestas_ids) ? repaso.hembras_expuestas_ids.length : 0} hembra(s) expuesta(s).</p>
          ${errorHTML}
          <div class="form-field">
            <label class="form-label" for="repro-cerrar-fecha">Fecha de salida del toro *</label>
            <input type="date" id="repro-cerrar-fecha" class="form-input" min="${esc(repaso.fecha || '')}" max="${esc(today)}" value="${esc(d.fecha_salida || today)}" required>
          </div>
          <div class="btn-row">
            <button type="submit" id="btn-save-repro-cerrar" class="btn btn--primary"${state.isSaving ? ' disabled' : ''}>
              ${state.isSaving ? 'Guardando…' : 'Confirmar cierre'}
            </button>
            <button type="button" class="btn btn--secondary" data-action="repro-cancel-panel">Cancelar</button>
          </div>
        </form>
      `;
    }

    if (state.activePanel === 'diag-form') {
      return `
        <form id="form-repro-diag" class="field-card field-card--highlight repro-form-card" novalidate>
          ${renderQuickReturnBannerHTML()}
          <h3 class="inline-panel__title">Registrar diagnóstico</h3>
          <p class="form-hint">Puede registrar preñez o vacía aunque no haya servicio previo en la app.</p>
          ${errorHTML}
          ${renderFemalePickerHTML(d.animal_id)}

          <div class="form-grid form-grid--two" style="margin-top:10px;">
            <div class="form-field">
              <label class="form-label" for="repro-diag-fecha">Fecha *</label>
              <input type="date" id="repro-diag-fecha" class="form-input" max="${esc(today)}" value="${esc(d.fecha)}" required>
            </div>
            <div class="form-field">
              <span class="form-label">Método *</span>
              <div class="segmented-group segmented-group--2" role="radiogroup" aria-label="Método">
                <label class="segmented-radio">
                  <input type="radio" name="repro_diag_metodo" value="eco"${d.metodo !== 'palpacion' ? ' checked' : ''}>
                  <span>Ecografía</span>
                </label>
                <label class="segmented-radio">
                  <input type="radio" name="repro_diag_metodo" value="palpacion"${d.metodo === 'palpacion' ? ' checked' : ''}>
                  <span>Palpación</span>
                </label>
              </div>
            </div>
          </div>

          <div class="form-field" style="margin-top:10px;">
            <span class="form-label">Resultado *</span>
            <div class="segmented-group segmented-group--2" role="radiogroup" aria-label="Resultado">
              <label class="segmented-radio">
                <input type="radio" name="repro_diag_resultado" value="prenada"${d.resultado !== 'vacia' ? ' checked' : ''}>
                <span>Preñada</span>
              </label>
              <label class="segmented-radio">
                <input type="radio" name="repro_diag_resultado" value="vacia"${d.resultado === 'vacia' ? ' checked' : ''}>
                <span>Vacía</span>
              </label>
            </div>
          </div>

          <div class="form-field" id="repro-diag-dias-wrap" style="margin-top:10px;"${d.resultado === 'vacia' ? ' hidden' : ''}>
            <label class="form-label" for="repro-diag-dias">Días de gestación estimados (opcional)</label>
            <input type="number" id="repro-diag-dias" class="form-input" inputmode="numeric" step="1" min="1" max="320" placeholder="Ej. 45" value="${esc(d.dias_gestacion)}">
          </div>

          <div class="form-field" style="margin-top:10px;">
            <label class="form-label" for="repro-diag-notas">Notas (opcional)</label>
            <textarea id="repro-diag-notas" class="form-input form-textarea termo-textarea--compact" maxlength="240" placeholder="Observaciones del examen…">${esc(d.notas)}</textarea>
          </div>

          <div class="btn-row">
            <button type="submit" id="btn-save-repro-diag" class="btn btn--primary"${state.isSaving ? ' disabled' : ''}>
              ${state.isSaving ? 'Guardando…' : 'Guardar diagnóstico'}
            </button>
            <button type="button" class="btn btn--secondary" data-action="repro-cancel-panel">Cancelar</button>
          </div>
        </form>
      `;
    }

    if (state.activePanel === 'parto-aborto-form') {
      const isAborto = d.evento_tipo === TIPOS.ABORTO;
      return `
        <form id="form-repro-pa" class="field-card field-card--highlight repro-form-card" novalidate>
          ${renderQuickReturnBannerHTML()}
          <h3 class="inline-panel__title">${isAborto ? 'Registrar aborto' : 'Registrar parto'}</h3>
          <p class="form-hint">Cierra la preñez activa de la hembra (no crea ficha de cría).</p>
          ${errorHTML}
          <div class="form-field" style="margin-bottom:10px;">
            <span class="form-label">Tipo de evento *</span>
            <div class="segmented-group segmented-group--2" role="radiogroup" aria-label="Tipo de evento">
              <label class="segmented-radio">
                <input type="radio" name="repro_pa_tipo" value="parto"${!isAborto ? ' checked' : ''}>
                <span>Parto</span>
              </label>
              <label class="segmented-radio">
                <input type="radio" name="repro_pa_tipo" value="aborto"${isAborto ? ' checked' : ''}>
                <span>Aborto</span>
              </label>
            </div>
          </div>
          ${renderFemalePickerHTML(d.animal_id)}
          <div class="form-field" style="margin-top:10px;">
            <label class="form-label" for="repro-pa-fecha">Fecha *</label>
            <input type="date" id="repro-pa-fecha" class="form-input" max="${esc(today)}" value="${esc(d.fecha)}" required>
          </div>
          <div class="form-field" style="margin-top:10px;">
            <label class="form-label" for="repro-pa-notas">Notas (opcional)</label>
            <textarea id="repro-pa-notas" class="form-input form-textarea termo-textarea--compact" maxlength="240" placeholder="Observaciones…">${esc(d.notas)}</textarea>
          </div>
          <div class="btn-row">
            <button type="submit" id="btn-save-repro-pa" class="btn btn--primary"${state.isSaving ? ' disabled' : ''}>
              ${state.isSaving ? 'Guardando…' : (isAborto ? 'Guardar aborto' : 'Guardar parto')}
            </button>
            <button type="button" class="btn btn--secondary" data-action="repro-cancel-panel">Cancelar</button>
          </div>
        </form>
      `;
    }

    if (state.activePanel === 'config-form') {
      return `
        <form id="form-repro-config" class="field-card field-card--highlight repro-form-card" novalidate>
          <h3 class="inline-panel__title">Ajustes de reproducción</h3>
          <p class="form-hint">Se guardan en este teléfono y viajan en los respaldos junto con los ajustes del termo.</p>
          ${errorHTML}
          <div class="form-grid form-grid--two">
            <div class="form-field">
              <label class="form-label" for="repro-cfg-puerperio">Puerperio mínimo (días)</label>
              <input type="number" id="repro-cfg-puerperio" class="form-input" inputmode="numeric" step="1" min="1" value="${esc(d.dias_puerperio_min)}" required>
            </div>
            <div class="form-field">
              <label class="form-label" for="repro-cfg-eco">Diagnóstico eco (días)</label>
              <input type="number" id="repro-cfg-eco" class="form-input" inputmode="numeric" step="1" min="1" value="${esc(d.dias_diagnostico_eco)}" required>
            </div>
            <div class="form-field">
              <label class="form-label" for="repro-cfg-palp">Diagnóstico palpación (días)</label>
              <input type="number" id="repro-cfg-palp" class="form-input" inputmode="numeric" step="1" min="1" value="${esc(d.dias_diagnostico_palp)}" required>
            </div>
            <div class="form-field">
              <label class="form-label" for="repro-cfg-gestacion">Gestación por defecto (días)</label>
              <input type="number" id="repro-cfg-gestacion" class="form-input" inputmode="numeric" step="1" min="1" value="${esc(d.dias_gestacion_default)}" required>
            </div>
          </div>
          <div class="btn-row">
            <button type="submit" id="btn-save-repro-config" class="btn btn--primary"${state.isSaving ? ' disabled' : ''}>
              ${state.isSaving ? 'Guardando…' : 'Guardar ajustes'}
            </button>
            <button type="button" class="btn btn--secondary" data-action="repro-cancel-panel">Cancelar</button>
          </div>
        </form>
      `;
    }

    return '';
  }

  /* ========================================================================
     Renderizado de las 3 Pestañas Principales
     ======================================================================== */

  function renderAgendaTabHTML() {
    const agenda = buildAgendaData();
    const emptyAll = agenda.totalPending === 0;

    return `
      <div class="repro-section-head">
        <div>
          <h2 class="view-header__title">Agenda reproductiva</h2>
          <p class="form-hint">${emptyAll ? 'Sin pendientes para hoy.' : `${agenda.totalPending} alerta(s) y tarea(s) activa(s). Toque un elemento para actuar.`}</p>
        </div>
      </div>

      ${state.notice ? `<div class="status-banner status-banner--ok repro-notice" role="status">${esc(state.notice)}</div>` : ''}

      ${emptyAll ? `
        <div class="field-card empty-state">
          <h3 class="empty-state__title">Todo al día</h3>
          <p class="empty-state__desc">Cuando registre celos, inseminaciones, repasos o alertas en el termo, aparecerán aquí para actuar con un toque.</p>
          <div class="btn-row" style="justify-content:center;">
            <button type="button" class="btn btn--primary btn--sm" data-goto-tab="servicios">Ir a Servicios e IA</button>
          </div>
        </div>
      ` : ''}

      ${agenda.ampmItems.length > 0 ? `
        <section class="field-card repro-agenda-card">
          <h3 class="field-card__title">Ventanas AM/PM (${agenda.ampmItems.length})</h3>
          <div class="repro-agenda-list">
            ${agenda.ampmItems.map((item) => `
              <button
                type="button"
                class="repro-agenda-item${item.ventana.status === 'vencida' ? ' repro-agenda-item--danger' : ''}"
                data-agenda-ia="${esc(item.animal.id)}"
                data-agenda-celo-id="${esc(item.celo.id)}"
              >
                <div class="repro-agenda-item__body">
                  <strong>${esc(formatAnimalLabel(item.animal))}</strong>
                  <span>Celo ${esc(item.celo.franja || 'AM')} (${esc(formatDateShort(item.celo.fecha))}) → IA ${esc(item.ventana.label)}</span>
                </div>
                <span class="repro-pill ${item.ventana.status === 'vencida' ? 'repro-pill--danger' : 'repro-pill--warn'}">
                  ${item.ventana.status === 'vencida' ? 'Vencida' : 'Hoy'}
                </span>
              </button>
            `).join('')}
          </div>
        </section>
      ` : ''}

      ${agenda.retornoItems.length > 0 ? `
        <section class="field-card repro-agenda-card">
          <h3 class="field-card__title">Posible retorno a celo 18–24 d (${agenda.retornoItems.length})</h3>
          <div class="repro-agenda-list">
            ${agenda.retornoItems.map((item) => `
              <button
                type="button"
                class="repro-agenda-item${item.esDia21 ? ' repro-agenda-item--peak' : ''}"
                data-agenda-celo="${esc(item.animal.id)}"
              >
                <div class="repro-agenda-item__body">
                  <strong>${esc(formatAnimalLabel(item.animal))}</strong>
                  <span>Servida el ${esc(formatDateShort(item.ia.fecha))} · ${item.dias} días${item.esDia21 ? ' · Día clave' : ''}</span>
                </div>
                <span class="repro-pill ${item.esDia21 ? 'repro-pill--peak' : 'repro-pill--info'}">
                  Día ${item.dias}
                </span>
              </button>
            `).join('')}
          </div>
        </section>
      ` : ''}

      ${agenda.diagItems.length > 0 ? `
        <section class="field-card repro-agenda-card">
          <h3 class="field-card__title">Listas para diagnóstico (${agenda.diagItems.length})</h3>
          <div class="repro-agenda-list">
            ${agenda.diagItems.map((item) => {
              const badges = [];
              if (item.listaEco) badges.push(`Eco ${state.reproConfig.dias_diagnostico_eco}d`);
              if (item.listaPalp) badges.push(`Palp ${state.reproConfig.dias_diagnostico_palp}d`);
              const srcTxt = item.ref.source === 'repaso' ? 'Repaso' : 'IA';
              return `
                <button
                  type="button"
                  class="repro-agenda-item"
                  data-agenda-diag="${esc(item.animal.id)}"
                >
                  <div class="repro-agenda-item__body">
                    <strong>${esc(formatAnimalLabel(item.animal))}</strong>
                    <span>${srcTxt} del ${esc(formatDateShort(item.ref.fecha))} · ${item.ref.days} días · ${esc(badges.join(' / '))}</span>
                  </div>
                  <span class="repro-pill repro-pill--ok">Diagnosticar</span>
                </button>
              `;
            }).join('')}
          </div>
        </section>
      ` : ''}

      ${agenda.termoAlerts.length > 0 ? `
        <section class="field-card repro-agenda-card">
          <h3 class="field-card__title">Alertas del termo (${agenda.termoAlerts.length})</h3>
          <div class="repro-agenda-list">
            ${agenda.termoAlerts.map((al) => `
              <button
                type="button"
                class="repro-agenda-item${al.level === 'danger' ? ' repro-agenda-item--danger' : ''}"
                data-goto-tab="termo"
              >
                <div class="repro-agenda-item__body">
                  <strong>${esc(al.title)}</strong>
                  <span>${esc(al.desc)}</span>
                </div>
                <span class="repro-pill ${al.level === 'danger' ? 'repro-pill--danger' : 'repro-pill--warn'}">Ver Termo</span>
              </button>
            `).join('')}
          </div>
        </section>
      ` : ''}
    `;
  }

  function renderEventCardHTML(rec, options = {}) {
    const showAnimal = options.showAnimal !== false;
    const today = getTodayLocalISO();
    const animal = rec.animal_id ? state.animalsById.get(rec.animal_id) : null;
    const animalLabel = animal ? formatAnimalLabel(animal) : (rec.animal_id ? 'Animal no encontrado' : '');
    const deleteDisabled = state.isDeleting ? ' disabled' : '';

    if (rec.tipo === TIPOS.CELO) {
      const ampm = computeAmPmWindow(rec.fecha, rec.franja, today, getCurrentLocalFranja());
      const signos = Array.isArray(rec.signos) ? rec.signos.join(', ') : '';
      return `
        <article class="field-card repro-event-card">
          <div class="repro-event-card__top">
            <div class="repro-event-card__info">
              <div class="repro-event-card__head">
                <span class="repro-pill repro-pill--celo">Celo ${esc(rec.franja || 'AM')}</span>
                ${showAnimal && animalLabel ? `<strong>${esc(animalLabel)}</strong>` : ''}
                <span class="repro-event-card__date">${esc(formatDateDisplay(rec.fecha))}${rec.hora ? ` · ${esc(rec.hora)}` : ''}</span>
              </div>
              ${ampm ? `<p class="repro-event-card__meta">${esc(ampm.summaryText)}</p>` : ''}
              ${signos ? `<p class="repro-event-card__meta">Signos: ${esc(signos)}</p>` : ''}
              ${rec.notas ? `<p class="repro-event-card__note">${esc(rec.notas)}</p>` : ''}
            </div>
            <button type="button" class="btn btn--danger-outline btn--sm repro-del-btn" data-delete-repro="${esc(rec.id)}"${deleteDisabled}>Eliminar</button>
          </div>
        </article>
      `;
    }

    if (rec.tipo === TIPOS.IA) {
      const bullTxt = [rec.toro_nombre || 'Toro', rec.toro_codigo ? `(${rec.toro_codigo})` : '', rec.toro_raza || ''].filter(Boolean).join(' ');
      const meta = [];
      meta.push(`${rec.pajillas_usadas || 1} ${(Number(rec.pajillas_usadas) === 2) ? 'pajillas' : 'pajilla'}`);
      if (rec.inseminador) meta.push(`Insem.: ${rec.inseminador}`);
      if (rec.condicion_corporal !== null && typeof rec.condicion_corporal !== 'undefined' && rec.condicion_corporal !== '') {
        meta.push(`CC: ${rec.condicion_corporal}`);
      }
      return `
        <article class="field-card repro-event-card">
          <div class="repro-event-card__top">
            <div class="repro-event-card__info">
              <div class="repro-event-card__head">
                <span class="repro-pill repro-pill--info">IA</span>
                ${showAnimal && animalLabel ? `<strong>${esc(animalLabel)}</strong>` : ''}
                <span class="repro-event-card__date">${esc(formatDateDisplay(rec.fecha))}</span>
              </div>
              <p class="repro-event-card__meta"><strong>${esc(bullTxt)}</strong> · ${esc(meta.join(' · '))}</p>
              ${rec.notas ? `<p class="repro-event-card__note">${esc(rec.notas)}</p>` : ''}
            </div>
            <button type="button" class="btn btn--danger-outline btn--sm repro-del-btn" data-delete-repro="${esc(rec.id)}"${deleteDisabled}>Eliminar</button>
          </div>
        </article>
      `;
    }

    if (rec.tipo === TIPOS.REPASO) {
      const active = isRepasoActivo(rec, today);
      const bullNames = Array.isArray(rec.toros) && rec.toros.length > 0
        ? rec.toros.map((t) => `#${t.chapeta || ''}${t.nombre ? ` ${t.nombre}` : ''}`.trim()).join(', ')
        : (Array.isArray(rec.toro_ids)
          ? rec.toro_ids.map((id) => {
            const b = state.animalsById.get(id);
            return b ? formatAnimalLabel(b) : 'Toro';
          }).join(', ')
          : 'Toro');
      const countFem = Array.isArray(rec.hembras_expuestas_ids) ? rec.hembras_expuestas_ids.length : 0;
      const dateRange = active
        ? `Desde ${formatDateDisplay(rec.fecha)}`
        : `${formatDateDisplay(rec.fecha)} → ${formatDateDisplay(rec.fecha_salida)}`;
      return `
        <article class="field-card repro-event-card">
          <div class="repro-event-card__top">
            <div class="repro-event-card__info">
              <div class="repro-event-card__head">
                <span class="repro-pill ${active ? 'repro-pill--warn' : 'repro-pill--muted'}">${active ? 'Repaso activo' : 'Repaso cerrado'}</span>
                <strong>${esc(rec.lote || 'Sin lote')}</strong>
                <span class="repro-event-card__date">${esc(dateRange)}</span>
              </div>
              <p class="repro-event-card__meta">Toro(s): ${esc(bullNames)} · ${countFem} hembra(s)</p>
              ${rec.notas ? `<p class="repro-event-card__note">${esc(rec.notas)}</p>` : ''}
            </div>
            <div class="repro-event-card__actions">
              ${active ? `<button type="button" class="btn btn--secondary btn--sm" data-open-cerrar-repaso="${esc(rec.id)}">Cerrar repaso</button>` : ''}
              <button type="button" class="btn btn--danger-outline btn--sm repro-del-btn" data-delete-repro="${esc(rec.id)}"${deleteDisabled}>Eliminar</button>
            </div>
          </div>
        </article>
      `;
    }

    if (rec.tipo === TIPOS.DIAGNOSTICO) {
      const isPos = normalizeDiagResult(rec.resultado) === 'prenada';
      const metLabel = rec.metodo === 'palpacion' ? 'Palpación' : 'Ecografía';
      const diasTxt = isPos && rec.dias_gestacion ? ` · ${rec.dias_gestacion} d gestación` : '';
      return `
        <article class="field-card repro-event-card">
          <div class="repro-event-card__top">
            <div class="repro-event-card__info">
              <div class="repro-event-card__head">
                <span class="repro-pill ${isPos ? 'repro-pill--ok' : 'repro-pill--muted'}">${isPos ? 'Preñada' : 'Vacía'}</span>
                ${showAnimal && animalLabel ? `<strong>${esc(animalLabel)}</strong>` : ''}
                <span class="repro-event-card__date">${esc(formatDateDisplay(rec.fecha))}</span>
              </div>
              <p class="repro-event-card__meta">${esc(metLabel + diasTxt)}</p>
              ${rec.notas ? `<p class="repro-event-card__note">${esc(rec.notas)}</p>` : ''}
            </div>
            <button type="button" class="btn btn--danger-outline btn--sm repro-del-btn" data-delete-repro="${esc(rec.id)}"${deleteDisabled}>Eliminar</button>
          </div>
        </article>
      `;
    }

    if (rec.tipo === TIPOS.PARTO || rec.tipo === TIPOS.ABORTO) {
      const isAborto = rec.tipo === TIPOS.ABORTO;
      return `
        <article class="field-card repro-event-card">
          <div class="repro-event-card__top">
            <div class="repro-event-card__info">
              <div class="repro-event-card__head">
                <span class="repro-pill ${isAborto ? 'repro-pill--danger' : 'repro-pill--ok'}">${isAborto ? 'Aborto' : 'Parto'}</span>
                ${showAnimal && animalLabel ? `<strong>${esc(animalLabel)}</strong>` : ''}
                <span class="repro-event-card__date">${esc(formatDateDisplay(rec.fecha))}</span>
              </div>
              ${rec.notas ? `<p class="repro-event-card__note">${esc(rec.notas)}</p>` : ''}
            </div>
            <button type="button" class="btn btn--danger-outline btn--sm repro-del-btn" data-delete-repro="${esc(rec.id)}"${deleteDisabled}>Eliminar</button>
          </div>
        </article>
      `;
    }

    return '';
  }

  function renderServiciosListInner() {
    const allowed = new Set([TIPOS.CELO, TIPOS.IA, TIPOS.REPASO]);
    const q = normalizeSearchText(state.serviciosSearch);
    const items = state.records
      .filter((r) => r && r.deleted !== true && allowed.has(r.tipo))
      .filter((r) => state.serviciosFilter === 'todos' || r.tipo === state.serviciosFilter)
      .filter((r) => {
        if (!q) return true;
        const animal = r.animal_id ? state.animalsById.get(r.animal_id) : null;
        const hay = normalizeSearchText([
          animal ? animal.chapeta : '',
          animal ? animal.nombre : '',
          r.lote || '',
          r.toro_nombre || '',
          r.toro_codigo || '',
          r.inseminador || '',
          r.notas || ''
        ].join(' '));
        return hay.includes(q);
      })
      .slice()
      .sort((a, b) => compareEventsAsc(b, a));

    if (items.length === 0) {
      return `
        <div class="field-card empty-state">
          <h3 class="empty-state__title">Sin registros en esta vista</h3>
          <p class="empty-state__desc">Use los botones <strong>+ Celo</strong>, <strong>+ IA</strong> o <strong>+ Repaso</strong> para empezar.</p>
        </div>
      `;
    }
    return `<div class="repro-events-list">${items.map((r) => renderEventCardHTML(r)).join('')}</div>`;
  }

  function renderServiciosTabHTML() {
    const chips = [
      { id: 'todos', label: 'Todos' },
      { id: TIPOS.CELO, label: 'Celos' },
      { id: TIPOS.IA, label: 'IA' },
      { id: TIPOS.REPASO, label: 'Repasos' }
    ];
    return `
      <div class="repro-section-head">
        <div>
          <h2 class="view-header__title">Servicios e IA</h2>
          <p class="form-hint">Celos (regla AM/PM), inseminaciones y repasos con toro.</p>
        </div>
        <button type="button" class="btn btn--secondary btn--sm" data-open-panel="config-form">Ajustes</button>
      </div>

      <div class="repro-action-bar">
        <button type="button" class="btn btn--primary btn--sm" data-open-panel="celo-form">+ Celo</button>
        <button type="button" class="btn btn--primary btn--sm" data-open-panel="ia-form">+ IA</button>
        <button type="button" class="btn btn--earth btn--sm" data-open-panel="repaso-form">+ Repaso</button>
      </div>

      ${state.notice ? `<div class="status-banner status-banner--ok repro-notice" role="status">${esc(state.notice)}</div>` : ''}
      ${renderActivePanelHTML()}

      <div class="search-box search-box--compact">
        <svg class="search-box__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7.5"/>
          <line x1="20.5" y1="20.5" x2="16.4" y2="16.4"/>
        </svg>
        <input type="search" id="input-repro-serv-search" class="form-input search-box__input" placeholder="Buscar chapeta, toro o lote…" value="${esc(state.serviciosSearch)}" aria-label="Buscar servicios e IA">
      </div>

      <div class="termo-canastilla-bar" role="group" aria-label="Filtrar servicios">
        ${chips.map((c) => `
          <button type="button" class="termo-canastilla-pill${state.serviciosFilter === c.id ? ' is-active' : ''}" data-serv-filter="${esc(c.id)}" aria-pressed="${state.serviciosFilter === c.id ? 'true' : 'false'}">
            ${esc(c.label)}
          </button>
        `).join('')}
      </div>

      <div id="repro-servicios-list">${renderServiciosListInner()}</div>
    `;
  }

  function renderPalpListInner() {
    const allowed = new Set([TIPOS.DIAGNOSTICO, TIPOS.PARTO, TIPOS.ABORTO]);
    const q = normalizeSearchText(state.palpSearch);
    const items = state.records
      .filter((r) => r && r.deleted !== true && allowed.has(r.tipo))
      .filter((r) => state.palpFilter === 'todos' || r.tipo === state.palpFilter)
      .filter((r) => {
        if (!q) return true;
        const animal = r.animal_id ? state.animalsById.get(r.animal_id) : null;
        const hay = normalizeSearchText([
          animal ? animal.chapeta : '',
          animal ? animal.nombre : '',
          r.resultado || '',
          r.metodo || '',
          r.notas || ''
        ].join(' '));
        return hay.includes(q);
      })
      .slice()
      .sort((a, b) => compareEventsAsc(b, a));

    if (items.length === 0) {
      return `
        <div class="field-card empty-state">
          <h3 class="empty-state__title">Sin diagnósticos, partos ni abortos</h3>
          <p class="empty-state__desc">Use los botones superiores para registrar el resultado de palpación, ecografía, parto o aborto.</p>
        </div>
      `;
    }
    return `<div class="repro-events-list">${items.map((r) => renderEventCardHTML(r)).join('')}</div>`;
  }

  function renderPalpacionTabHTML() {
    const today = getTodayLocalISO();
    const pendientes = [];
    getActiveFemales().forEach((f) => {
      const derived = deriveFemaleReproState(f.id, state.records, state.reproConfig, today);
      if (derived.pendienteDiagnostico && derived.pendienteRef) {
        pendientes.push({ animal: f, derived });
      }
    });
    pendientes.sort((a, b) => b.derived.pendienteRef.days - a.derived.pendienteRef.days);

    const chips = [
      { id: 'todos', label: 'Todos' },
      { id: TIPOS.DIAGNOSTICO, label: 'Diagnósticos' },
      { id: TIPOS.PARTO, label: 'Partos' },
      { id: TIPOS.ABORTO, label: 'Abortos' }
    ];

    return `
      <div class="repro-section-head">
        <div>
          <h2 class="view-header__title">Palpación y Partos</h2>
          <p class="form-hint">Registro individual de diagnóstico, parto y aborto.</p>
        </div>
      </div>

      <div class="repro-action-bar">
        <button type="button" class="btn btn--primary btn--sm" data-open-panel="diag-form">+ Diagnóstico</button>
        <button type="button" class="btn btn--primary btn--sm" data-open-pa="parto">+ Parto</button>
        <button type="button" class="btn btn--danger-outline btn--sm" data-open-pa="aborto">+ Aborto</button>
      </div>

      ${state.notice ? `<div class="status-banner status-banner--ok repro-notice" role="status">${esc(state.notice)}</div>` : ''}
      ${renderActivePanelHTML()}

      <section class="field-card repro-agenda-card">
        <h3 class="field-card__title">Pendientes de diagnóstico (${pendientes.length})</h3>
        ${pendientes.length > 0 ? `
          <div class="repro-agenda-list">
            ${pendientes.map(({ animal, derived }) => {
              const ref = derived.pendienteRef;
              const tags = [];
              if (derived.listaEco) tags.push(`Eco`);
              if (derived.listaPalp) tags.push(`Palp`);
              return `
                <button type="button" class="repro-agenda-item" data-agenda-diag="${esc(animal.id)}">
                  <div class="repro-agenda-item__body">
                    <strong>${esc(formatAnimalLabel(animal))}</strong>
                    <span>${ref.source === 'repaso' ? 'Repaso' : 'IA'} del ${esc(formatDateShort(ref.fecha))} · ${ref.days} d · ${esc(tags.join(' / '))}</span>
                  </div>
                  <span class="repro-pill repro-pill--ok">Diagnosticar</span>
                </button>
              `;
            }).join('')}
          </div>
        ` : `<p class="form-hint" style="margin-top:6px;">No hay hembras cumpliendo días mínimos (${state.reproConfig.dias_diagnostico_eco} d eco / ${state.reproConfig.dias_diagnostico_palp} d palpación).</p>`}
      </section>

      <div class="search-box search-box--compact">
        <svg class="search-box__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7.5"/>
          <line x1="20.5" y1="20.5" x2="16.4" y2="16.4"/>
        </svg>
        <input type="search" id="input-repro-palp-search" class="form-input search-box__input" placeholder="Buscar chapeta, método o nota…" value="${esc(state.palpSearch)}" aria-label="Buscar diagnósticos y partos">
      </div>

      <div class="termo-canastilla-bar" role="group" aria-label="Filtrar eventos">
        ${chips.map((c) => `
          <button type="button" class="termo-canastilla-pill${state.palpFilter === c.id ? ' is-active' : ''}" data-palp-filter="${esc(c.id)}" aria-pressed="${state.palpFilter === c.id ? 'true' : 'false'}">
            ${esc(c.label)}
          </button>
        `).join('')}
      </div>

      <div id="repro-palp-list">${renderPalpListInner()}</div>
    `;
  }

  /* ========================================================================
     Acciones de Guardado y Borrado Lógico
     ======================================================================== */

  function refreshLiveLocksAndPreviews() {
    if (!state.activePanel || !state.formDraft) return;
    syncDraftFromDOM();

    if (state.activePanel === 'celo-form') {
      const previewEl = document.getElementById('repro-ampm-preview');
      if (previewEl) {
        const preview = computeAmPmWindow(state.formDraft.fecha || getTodayLocalISO(), state.formDraft.franja || 'AM', getTodayLocalISO(), getCurrentLocalFranja());
        previewEl.innerHTML = `<strong>Regla AM/PM:</strong> ${esc(preview ? preview.summaryText : 'Seleccione fecha y franja.')}`;
      }
    }

    if (state.activePanel === 'diag-form') {
      const wrap = document.getElementById('repro-diag-dias-wrap');
      if (wrap) wrap.hidden = state.formDraft.resultado === 'vacia';
    }

    const locksEl = document.getElementById('repro-live-locks');
    const evaluation = evaluateCurrentDraftLocks();
    if (locksEl) {
      locksEl.innerHTML = renderLocksHTML(evaluation);
    }

    if (state.activePanel === 'ia-form') {
      const saveBtn = document.getElementById('btn-save-repro-ia');
      if (saveBtn) {
        saveBtn.disabled = state.isSaving || evaluation.hasBlock || getTermoLotes().length === 0;
      }
    }
  }

  function runWithRedConfirm(evaluation, executeSaveFn) {
    if (evaluation && evaluation.hasRed && typeof host.openConfirmModal === 'function') {
      const redMessages = evaluation.locks
        .filter((l) => l.level === 'red')
        .map((l) => `${l.title}: ${l.message}`)
        .join('\n\n');
      host.openConfirmModal({
        pushHistory: true,
        unwindBeforeLeave: true,
        title: 'Confirmar alerta crítica',
        message: redMessages,
        stayLabel: 'Cancelar',
        leaveLabel: 'Confirmar y guardar',
        onLeave: () => {
          executeSaveFn();
        }
      });
      return;
    }
    executeSaveFn();
  }

  async function handleSaveCelo() {
    if (state.isSaving) return;
    syncDraftFromDOM();
    const d = state.formDraft;
    const today = getTodayLocalISO();
    const female = d.animal_id ? state.animalsById.get(d.animal_id) : null;
    if (!female || !isActiveAnimal(female) || !isFemale(female)) {
      state.formError = 'Seleccione una hembra activa.';
      rerenderActiveTab();
      return;
    }
    if (!parseLocalDateParts(d.fecha)) {
      state.formError = 'Seleccione una fecha válida.';
      rerenderActiveTab();
      return;
    }
    if (d.fecha > today) {
      state.formError = 'La fecha del celo no puede ser posterior a hoy.';
      rerenderActiveTab();
      return;
    }

    const lockEval = evaluateReproLocks({
      kind: TIPOS.CELO,
      female,
      eventFecha: d.fecha,
      animalsById: state.animalsById,
      reproRecords: state.records,
      reproConfig: state.reproConfig,
      todayISO: today
    });

    const execute = async () => {
      if (state.isSaving) return;
      state.isSaving = true;
      state.formError = '';
      const btn = document.getElementById('btn-save-repro-celo');
      if (btn) btn.disabled = true;
      try {
        const signos = Array.isArray(d.signos) ? d.signos.slice() : [];
        const extra = String(d.signos_texto || '').trim();
        if (extra) signos.push(extra);
        const franja = d.franja === 'PM' ? 'PM' : 'AM';
        await DB.put('reproduccion', {
          tipo: TIPOS.CELO,
          animal_id: female.id,
          fecha: d.fecha,
          franja,
          hora: String(d.hora || '').trim(),
          signos,
          notas: String(d.notas || '').trim(),
          deleted: false
        });
        await reloadFromDB();
        await host.refreshStats();
        const ampm = computeAmPmWindow(d.fecha, franja, today, getCurrentLocalFranja());
        state.notice = `Celo ${franja} guardado para ${formatAnimalLabel(female)}. ${ampm ? ampm.summaryText : ''}`;
        host.showToast(`Celo registrado (${formatAnimalLabel(female)}).`);
        closeActivePanel({ rerender: true });
      } catch (err) {
        host.reportError(err, 'Error guardando celo');
      } finally {
        state.isSaving = false;
        const btnAfter = document.getElementById('btn-save-repro-celo');
        if (btnAfter) btnAfter.disabled = false;
      }
    };

    runWithRedConfirm(lockEval, execute);
  }

  async function handleSaveIA() {
    if (state.isSaving) return;
    syncDraftFromDOM();
    const d = state.formDraft;
    const today = getTodayLocalISO();
    const female = d.animal_id ? state.animalsById.get(d.animal_id) : null;
    if (!female || !isActiveAnimal(female) || !isFemale(female)) {
      state.formError = 'Seleccione una hembra activa.';
      rerenderActiveTab();
      return;
    }
    if (!parseLocalDateParts(d.fecha)) {
      state.formError = 'Seleccione una fecha válida.';
      rerenderActiveTab();
      return;
    }
    if (d.fecha > today) {
      state.formError = 'La fecha de IA no puede ser posterior a hoy.';
      rerenderActiveTab();
      return;
    }

    const lotes = getTermoLotes();
    const movs = getTermoMovimientos();
    const lote = lotes.find((l) => l.id === d.lote_pajilla_id) || null;
    if (!lote) {
      state.formError = 'Seleccione un lote de pajillas del termo.';
      rerenderActiveTab();
      return;
    }
    const pajillasUsadas = Number(d.pajillas_usadas) === 2 ? 2 : 1;
    const currentStock = TERMO.calculateLoteStock(lote, movs);

    const rawCC = String(d.condicion_corporal || '').trim();
    let ccVal = null;
    if (rawCC !== '') {
      const parsedCC = Number(rawCC);
      if (!Number.isFinite(parsedCC) || parsedCC < 1 || parsedCC > 5) {
        state.formError = 'La condición corporal debe estar entre 1.0 y 5.0.';
        rerenderActiveTab();
        return;
      }
      ccVal = Math.round(parsedCC * 100) / 100;
    }

    const lockEval = evaluateReproLocks({
      kind: TIPOS.IA,
      female,
      semenLote: lote,
      pajillasUsadas,
      currentStock,
      eventFecha: d.fecha,
      animalsById: state.animalsById,
      reproRecords: state.records,
      reproConfig: state.reproConfig,
      todayISO: today
    });

    if (lockEval.hasBlock) {
      state.formError = 'Stock insuficiente en el termo para registrar esta IA.';
      rerenderActiveTab();
      return;
    }

    const derived = deriveFemaleReproState(female.id, state.records, state.reproConfig, today);
    const celoId = d.celo_id || (derived.celoAbierto ? derived.celoAbierto.id : null);

    const execute = async () => {
      if (state.isSaving) return;
      state.isSaving = true;
      state.formError = '';
      const btn = document.getElementById('btn-save-repro-ia');
      if (btn) btn.disabled = true;
      try {
        const res = await DB.saveIAWithStrawMovement({
          animal_id: female.id,
          fecha: d.fecha,
          lote_pajilla_id: lote.id,
          pajillas_usadas: pajillasUsadas,
          inseminador: String(d.inseminador || '').trim(),
          condicion_corporal: ccVal,
          notas: String(d.notas || '').trim(),
          toro_nombre: String(lote.toro_nombre || '').trim(),
          toro_codigo: String(lote.toro_codigo || '').trim(),
          toro_raza: String(lote.raza || '').trim(),
          celo_id: celoId || null
        }, {
          motivo: `IA en ${formatAnimalLabel(female)}`
        });
        await Promise.all([
          reloadFromDB(),
          typeof TERMO.reloadFromDB === 'function' ? TERMO.reloadFromDB() : Promise.resolve()
        ]);
        await host.refreshStats();
        state.notice = `IA registrada en ${formatAnimalLabel(female)}. Stock restante de "${lote.toro_nombre}": ${res.resultingStock}.`;
        host.showToast(`IA guardada. Stock restante: ${res.resultingStock}.`);
        closeActivePanel({ rerender: true });
      } catch (err) {
        if (err && (err.code === 'INSUFFICIENT_STOCK' || err.code === 'LOTE_NOT_FOUND')) {
          state.formError = err.message;
          rerenderActiveTab();
        } else {
          host.reportError(err, 'Error guardando IA');
        }
      } finally {
        state.isSaving = false;
        const btnAfter = document.getElementById('btn-save-repro-ia');
        if (btnAfter) btnAfter.disabled = false;
      }
    };

    runWithRedConfirm(lockEval, execute);
  }

  async function handleSaveRepaso() {
    if (state.isSaving) return;
    syncDraftFromDOM();
    const d = state.formDraft;
    const today = getTodayLocalISO();
    const lote = String(d.lote || '').trim();
    if (!lote) {
      state.formError = 'Seleccione un lote.';
      rerenderActiveTab();
      return;
    }
    if (!parseLocalDateParts(d.fecha)) {
      state.formError = 'Seleccione una fecha de entrada válida.';
      rerenderActiveTab();
      return;
    }
    if (d.fecha > today) {
      state.formError = 'La fecha de entrada no puede ser posterior a hoy.';
      rerenderActiveTab();
      return;
    }
    const fechaSalida = String(d.fecha_salida || '').trim();
    if (fechaSalida) {
      if (!parseLocalDateParts(fechaSalida) || fechaSalida < d.fecha || fechaSalida > today) {
        state.formError = 'La fecha de salida debe ser igual o posterior a la entrada y no futura.';
        rerenderActiveTab();
        return;
      }
    }

    const toroIds = Array.isArray(d.toro_ids) ? d.toro_ids.filter((id) => state.animalsById.has(id)) : [];
    if (toroIds.length === 0) {
      state.formError = 'Seleccione al menos un toro activo.';
      rerenderActiveTab();
      return;
    }
    const hembrasIds = Array.isArray(d.hembras_expuestas_ids)
      ? d.hembras_expuestas_ids.filter((id) => {
        const a = state.animalsById.get(id);
        return a && isActiveAnimal(a) && isFemale(a);
      })
      : [];
    if (hembrasIds.length === 0) {
      state.formError = 'Seleccione al menos una hembra expuesta.';
      rerenderActiveTab();
      return;
    }

    const torosData = toroIds.map((id) => {
      const b = state.animalsById.get(id);
      return {
        id: b.id,
        chapeta: String(b.chapeta || '').trim(),
        nombre: String(b.nombre || '').trim(),
        raza: String(b.raza || '').trim()
      };
    });

    state.isSaving = true;
    state.formError = '';
    const btn = document.getElementById('btn-save-repro-repaso');
    if (btn) btn.disabled = true;
    try {
      await DB.put('reproduccion', {
        tipo: TIPOS.REPASO,
        lote,
        fecha: d.fecha,
        fecha_salida: fechaSalida,
        toro_ids: toroIds,
        toros: torosData,
        hembras_expuestas_ids: hembrasIds,
        notas: String(d.notas || '').trim(),
        deleted: false
      });
      await reloadFromDB();
      await host.refreshStats();
      state.notice = `Repaso registrado en "${lote}" con ${hembrasIds.length} hembra(s).`;
      host.showToast('Repaso guardado.');
      closeActivePanel({ rerender: true });
    } catch (err) {
      host.reportError(err, 'Error guardando repaso con toro');
    } finally {
      state.isSaving = false;
      const btnAfter = document.getElementById('btn-save-repro-repaso');
      if (btnAfter) btnAfter.disabled = false;
    }
  }

  async function handleSaveCerrarRepaso() {
    if (state.isSaving) return;
    syncDraftFromDOM();
    const d = state.formDraft;
    const today = getTodayLocalISO();
    const repaso = state.records.find((r) => r.id === (state.closingRepasoId || d.repaso_id) && r.tipo === TIPOS.REPASO);
    if (!repaso) {
      state.formError = 'No se encontró el repaso.';
      rerenderActiveTab();
      return;
    }
    const fechaSalida = String(d.fecha_salida || '').trim();
    if (!parseLocalDateParts(fechaSalida) || fechaSalida < repaso.fecha || fechaSalida > today) {
      state.formError = 'La fecha de salida debe ser igual o posterior a la entrada y no futura.';
      rerenderActiveTab();
      return;
    }
    state.isSaving = true;
    state.formError = '';
    const btn = document.getElementById('btn-save-repro-cerrar');
    if (btn) btn.disabled = true;
    try {
      await DB.put('reproduccion', Object.assign({}, repaso, {
        fecha_salida: fechaSalida,
        deleted: false
      }));
      await reloadFromDB();
      await host.refreshStats();
      state.notice = `Repaso en "${repaso.lote || ''}" cerrado el ${formatDateDisplay(fechaSalida)}.`;
      host.showToast('Repaso cerrado.');
      closeActivePanel({ rerender: true });
    } catch (err) {
      host.reportError(err, 'Error cerrando repaso');
    } finally {
      state.isSaving = false;
      const btnAfter = document.getElementById('btn-save-repro-cerrar');
      if (btnAfter) btnAfter.disabled = false;
    }
  }

  async function handleSaveDiag() {
    if (state.isSaving) return;
    syncDraftFromDOM();
    const d = state.formDraft;
    const today = getTodayLocalISO();
    const female = d.animal_id ? state.animalsById.get(d.animal_id) : null;
    if (!female || !isActiveAnimal(female) || !isFemale(female)) {
      state.formError = 'Seleccione una hembra activa.';
      rerenderActiveTab();
      return;
    }
    if (!parseLocalDateParts(d.fecha) || d.fecha > today) {
      state.formError = 'Seleccione una fecha válida (no futura).';
      rerenderActiveTab();
      return;
    }
    const resultado = d.resultado === 'vacia' ? 'vacia' : 'prenada';
    let diasGest = null;
    if (resultado === 'prenada' && String(d.dias_gestacion || '').trim() !== '') {
      const parsed = Number(d.dias_gestacion);
      if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 1 || parsed > 320) {
        state.formError = 'Los días de gestación deben ser un entero entre 1 y 320.';
        rerenderActiveTab();
        return;
      }
      diasGest = parsed;
    }

    state.isSaving = true;
    state.formError = '';
    const btn = document.getElementById('btn-save-repro-diag');
    if (btn) btn.disabled = true;
    try {
      await DB.put('reproduccion', {
        tipo: TIPOS.DIAGNOSTICO,
        animal_id: female.id,
        fecha: d.fecha,
        metodo: d.metodo === 'palpacion' ? 'palpacion' : 'eco',
        resultado,
        dias_gestacion: diasGest,
        notas: String(d.notas || '').trim(),
        deleted: false
      });
      await reloadFromDB();
      await host.refreshStats();
      state.notice = `Diagnóstico guardado: ${formatAnimalLabel(female)} → ${resultado === 'prenada' ? 'Preñada' : 'Vacía'}.`;
      host.showToast('Diagnóstico guardado.');
      closeActivePanel({ rerender: true });
    } catch (err) {
      host.reportError(err, 'Error guardando diagnóstico');
    } finally {
      state.isSaving = false;
      const btnAfter = document.getElementById('btn-save-repro-diag');
      if (btnAfter) btnAfter.disabled = false;
    }
  }

  async function handleSavePartoAborto() {
    if (state.isSaving) return;
    syncDraftFromDOM();
    const d = state.formDraft;
    const today = getTodayLocalISO();
    const female = d.animal_id ? state.animalsById.get(d.animal_id) : null;
    if (!female || !isActiveAnimal(female) || !isFemale(female)) {
      state.formError = 'Seleccione una hembra activa.';
      rerenderActiveTab();
      return;
    }
    if (!parseLocalDateParts(d.fecha) || d.fecha > today) {
      state.formError = 'Seleccione una fecha válida (no futura).';
      rerenderActiveTab();
      return;
    }
    const eventoTipo = d.evento_tipo === TIPOS.ABORTO ? TIPOS.ABORTO : TIPOS.PARTO;

    state.isSaving = true;
    state.formError = '';
    const btn = document.getElementById('btn-save-repro-pa');
    if (btn) btn.disabled = true;
    try {
      await DB.put('reproduccion', {
        tipo: eventoTipo,
        animal_id: female.id,
        fecha: d.fecha,
        notas: String(d.notas || '').trim(),
        deleted: false
      });
      await reloadFromDB();
      await host.refreshStats();
      state.notice = `${eventoTipo === TIPOS.ABORTO ? 'Aborto' : 'Parto'} registrado en ${formatAnimalLabel(female)}.`;
      host.showToast(`${eventoTipo === TIPOS.ABORTO ? 'Aborto' : 'Parto'} guardado.`);
      closeActivePanel({ rerender: true });
    } catch (err) {
      host.reportError(err, 'Error guardando evento');
    } finally {
      state.isSaving = false;
      const btnAfter = document.getElementById('btn-save-repro-pa');
      if (btnAfter) btnAfter.disabled = false;
    }
  }

  async function handleSaveConfig() {
    if (state.isSaving) return;
    syncDraftFromDOM();
    const d = state.formDraft;
    const puerp = Number(d.dias_puerperio_min);
    const eco = Number(d.dias_diagnostico_eco);
    const palp = Number(d.dias_diagnostico_palp);
    const gest = Number(d.dias_gestacion_default);

    if (!Number.isInteger(puerp) || puerp < 1) {
      state.formError = 'Puerperio mínimo debe ser entero >= 1.';
      rerenderActiveTab();
      return;
    }
    if (!Number.isInteger(eco) || eco < 1 || !Number.isInteger(palp) || palp < 1) {
      state.formError = 'Los días de diagnóstico deben ser enteros >= 1.';
      rerenderActiveTab();
      return;
    }
    if (!Number.isInteger(gest) || gest < 1) {
      state.formError = 'Los días de gestación por defecto deben ser entero >= 1.';
      rerenderActiveTab();
      return;
    }

    state.isSaving = true;
    state.formError = '';
    const btn = document.getElementById('btn-save-repro-config');
    if (btn) btn.disabled = true;
    try {
      const updated = await DB.setReproConfig({
        dias_puerperio_min: puerp,
        dias_diagnostico_eco: eco,
        dias_diagnostico_palp: palp,
        dias_gestacion_default: gest
      });
      state.reproConfig = updated;
      if (typeof TERMO.reloadFromDB === 'function') {
        await TERMO.reloadFromDB();
      }
      await host.refreshStats();
      state.notice = 'Ajustes de reproducción guardados.';
      host.showToast('Ajustes guardados.');
      closeActivePanel({ rerender: true });
    } catch (err) {
      host.reportError(err, 'Error guardando ajustes de reproducción');
    } finally {
      state.isSaving = false;
      const btnAfter = document.getElementById('btn-save-repro-config');
      if (btnAfter) btnAfter.disabled = false;
    }
  }

  function confirmDeleteReproEvent(recordId, onAfterDelete) {
    if (state.isDeleting) return;
    const rec = state.records.find((r) => r.id === recordId);
    if (!rec) return;
    const isIA = rec.tipo === TIPOS.IA;
    const msg = isIA
      ? '¿Eliminar esta IA? Se marcarán como eliminados el evento y su descuento de pajillas en el termo de forma atómica.'
      : '¿Desea marcar como eliminado este evento? Se conserva como borrado lógico para sincronización segura.';

    host.openConfirmModal({
      pushHistory: true,
      unwindBeforeLeave: true,
      title: isIA ? 'Eliminar IA y restaurar pajillas' : 'Eliminar registro',
      message: msg,
      stayLabel: 'Cancelar',
      leaveLabel: 'Eliminar',
      onLeave: async () => {
        if (state.isDeleting) return;
        state.isDeleting = true;
        try {
          if (isIA) {
            await DB.softDeleteIAWithStrawMovement(rec.id);
            await Promise.all([
              reloadFromDB(),
              typeof TERMO.reloadFromDB === 'function' ? TERMO.reloadFromDB() : Promise.resolve()
            ]);
          } else {
            await DB.softDelete('reproduccion', rec.id);
            await reloadFromDB();
          }
          await host.refreshStats();
          state.notice = isIA ? 'IA eliminada y stock del termo restaurado.' : 'Registro eliminado.';
          host.showToast(state.notice);
          if (typeof onAfterDelete === 'function') {
            onAfterDelete();
          } else {
            rerenderActiveTab();
          }
        } catch (err) {
          host.reportError(err, 'Error eliminando registro reproductivo');
        } finally {
          state.isDeleting = false;
        }
      }
    });
  }

  /* ========================================================================
     Integración con Ficha del Animal (pestaña Ciclo e IA en hato.js)
     ======================================================================== */

  function renderAnimalCicloHTML(animal) {
    if (!animal) return '';
    syncAnimalsSnapshot();
    const today = getTodayLocalISO();
    const isActive = isActiveAnimal(animal);

    if (isMale(animal)) {
      const bullRepasos = state.records
        .filter((r) => r && r.deleted !== true && r.tipo === TIPOS.REPASO && Array.isArray(r.toro_ids) && r.toro_ids.includes(animal.id))
        .slice()
        .sort((a, b) => compareEventsAsc(b, a));
      const activos = bullRepasos.filter((r) => isRepasoActivo(r, today));
      const historicos = bullRepasos.filter((r) => !isRepasoActivo(r, today));

      return `
        <div class="repro-ficha-root" data-repro-ficha-animal="${esc(animal.id)}">
          <div class="field-card">
            <div class="ficha-detail-head">
              <div>
                <h2 class="field-card__title">Repasos con toro</h2>
                <p class="form-hint">${activos.length} activo(s) · ${historicos.length} histórico(s)</p>
              </div>
              ${isActive ? `<button type="button" class="btn btn--earth btn--sm" data-ficha-quick="repaso" data-animal-id="${esc(animal.id)}">+ Nuevo repaso</button>` : ''}
            </div>

            ${bullRepasos.length === 0 ? `
              <p class="form-hint" style="margin-top:8px;">Este macho no tiene repasos registrados aún.</p>
            ` : `
              <div class="repro-events-list" style="margin-top:10px;">
                ${bullRepasos.map((r) => renderEventCardHTML(r, { showAnimal: false })).join('')}
              </div>
            `}
          </div>
        </div>
      `;
    }

    const derived = deriveFemaleReproState(animal.id, state.records, state.reproConfig, today);
    const stateCls = `repro-state--${derived.estado}`;

    return `
      <div class="repro-ficha-root" data-repro-ficha-animal="${esc(animal.id)}">
        <div class="field-card">
          <div class="repro-ficha-header">
            <div class="repro-ficha-badges">
              <span class="repro-state-badge ${esc(stateCls)}">${esc(derived.estadoLabel)}</span>
              ${derived.estado === 'servida' && derived.enRepaso ? '<span class="repro-pill repro-pill--warn">En repaso</span>' : ''}
              ${derived.enPuerperio ? `<span class="repro-pill repro-pill--warn">Puerperio (${derived.diasDesdeParto} d)</span>` : ''}
              ${derived.pendienteDiagnostico ? '<span class="repro-pill repro-pill--ok">Pend. diagnóstico</span>' : ''}
            </div>
            ${derived.ventanaAmPm ? `<p class="repro-event-card__meta" style="margin-top:6px;"><strong>${esc(derived.ventanaAmPm.summaryText)}</strong></p>` : ''}
            ${derived.fppEstimada ? `<p class="repro-event-card__meta" style="margin-top:4px;">FPP estimada: <strong>${esc(formatDateDisplay(derived.fppEstimada))}</strong></p>` : ''}
          </div>

          <div class="repro-kpi-grid">
            <div class="termo-nitro-stat">
              <dt>Días desde servicio</dt>
              <dd>${derived.diasDesdeServicio !== null ? `${derived.diasDesdeServicio} d` : '—'}</dd>
            </div>
            <div class="termo-nitro-stat">
              <dt>Servicios (ciclo / total)</dt>
              <dd>${derived.serviciosEnCiclo} / ${derived.totalIAs}</dd>
            </div>
          </div>

          ${isActive ? `
            <div class="repro-ficha-actions">
              <button type="button" class="btn btn--primary btn--sm" data-ficha-quick="celo" data-animal-id="${esc(animal.id)}">+ Celo</button>
              <button type="button" class="btn btn--primary btn--sm" data-ficha-quick="ia" data-animal-id="${esc(animal.id)}">+ IA</button>
              <button type="button" class="btn btn--secondary btn--sm" data-ficha-quick="diag" data-animal-id="${esc(animal.id)}">+ Diagnóstico</button>
              <button type="button" class="btn btn--earth btn--sm" data-ficha-quick="parto-aborto" data-animal-id="${esc(animal.id)}">+ Parto / Aborto</button>
            </div>
          ` : ''}
        </div>

        <div class="field-card">
          <h3 class="field-card__title" style="margin-bottom:8px;">Historial reproductivo (${derived.history.length})</h3>
          ${derived.history.length === 0 ? `
            <p class="form-hint">Sin eventos reproductivos registrados para <strong>#${esc(animal.chapeta)}</strong>.</p>
          ` : `
            <div class="repro-events-list">
              ${derived.history.map((r) => renderEventCardHTML(r, { showAnimal: false })).join('')}
            </div>
          `}
        </div>
      </div>
    `;
  }

  function prepareAnimalQuickAction(actionKind, animalId) {
    syncAnimalsSnapshot();
    let targetView = 'repro-celos';
    let targetTab = 'servicios';
    let panel = 'celo-form';
    const opts = { isQuick: true, returnAnimalId: animalId, animalId, rerender: false };

    if (actionKind === 'celo') {
      panel = 'celo-form';
    } else if (actionKind === 'ia') {
      panel = 'ia-form';
    } else if (actionKind === 'repaso') {
      panel = 'repaso-form';
      opts.bullId = animalId;
    } else if (actionKind === 'diag') {
      panel = 'diag-form';
      targetView = 'repro-palpaciones';
      targetTab = 'palpacion';
    } else if (actionKind === 'parto-aborto') {
      panel = 'parto-aborto-form';
      opts.eventoTipo = TIPOS.PARTO;
      targetView = 'repro-palpaciones';
      targetTab = 'palpacion';
    }

    state.activeTab = targetTab;
    state.quickActionPending = true;
    openPanel(panel, opts);
    host.navigateToView(targetView);
  }

  function bindAnimalCicloEvents(panelEl, animal) {
    if (!panelEl || !animal) return;
    const root = panelEl.querySelector('.repro-ficha-root');
    if (!root || root.getAttribute('data-repro-bound') === '1') return;
    root.setAttribute('data-repro-bound', '1');

    root.addEventListener('click', (e) => {
      const quickBtn = e.target.closest('[data-ficha-quick]');
      if (quickBtn) {
        const actionKind = quickBtn.getAttribute('data-ficha-quick');
        const targetId = quickBtn.getAttribute('data-animal-id') || animal.id;
        prepareAnimalQuickAction(actionKind, targetId);
        return;
      }

      const closeRepBtn = e.target.closest('[data-open-cerrar-repaso]');
      if (closeRepBtn) {
        const repId = closeRepBtn.getAttribute('data-open-cerrar-repaso');
        state.activeTab = 'servicios';
        state.quickActionPending = true;
        openPanel('cerrar-repaso', { isQuick: true, returnAnimalId: animal.id, repasoId: repId, rerender: false });
        host.navigateToView('repro-celos');
        return;
      }

      const delBtn = e.target.closest('[data-delete-repro]');
      if (delBtn) {
        confirmDeleteReproEvent(delBtn.getAttribute('data-delete-repro'), () => {
          host.rerenderCurrentView(false);
        });
      }
    });
  }

  /* ========================================================================
     Renderizado Principal y Enlace de Eventos (Reproducción)
     ======================================================================== */

  function syncTabsDOM(outlet) {
    const targetOutlet = outlet || currentOutlet;
    if (!targetOutlet) return;
    const tabMeta = TAB_BY_ID[state.activeTab] || TABS[0];

    targetOutlet.querySelectorAll('.repro-tab[data-repro-tab]').forEach((btn) => {
      const isMatch = btn.getAttribute('data-repro-tab') === state.activeTab;
      btn.classList.toggle('is-active', isMatch);
      btn.setAttribute('aria-selected', isMatch ? 'true' : 'false');
    });

    const panelEl = targetOutlet.querySelector('#repro-tab-panel');
    if (panelEl) {
      panelEl.setAttribute('aria-labelledby', `repro-tab-${state.activeTab}`);
    }

    const topTitle = typeof document !== 'undefined' ? document.getElementById('topbar-finca-name') : null;
    if (topTitle) {
      topTitle.textContent = tabMeta.title;
    }
    if (typeof document !== 'undefined') {
      const suffix = (document.title.split('—')[1] || 'Hatajo').trim();
      document.title = `${tabMeta.title} — ${suffix}`;
    }
  }

  function renderTabPanelContent(panelEl) {
    if (!panelEl) return;
    if (state.activeTab === 'termo') {
      panelEl.innerHTML = '<div id="repro-termo-root"></div>';
      const termoRoot = panelEl.querySelector('#repro-termo-root');
      if (termoRoot && typeof TERMO.renderInto === 'function') {
        TERMO.renderInto(termoRoot);
      }
      if (termoRoot && typeof TERMO.bindEvents === 'function') {
        TERMO.bindEvents(termoRoot);
      }
      boundMainRoot = null;
      return;
    }

    panelEl.innerHTML = `<div id="repro-main-root">${
      state.activeTab === 'servicios'
        ? renderServiciosTabHTML()
        : state.activeTab === 'palpacion'
          ? renderPalpacionTabHTML()
          : renderAgendaTabHTML()
    }</div>`;
    const mainRoot = panelEl.querySelector('#repro-main-root');
    if (mainRoot) {
      bindMainRootEvents(mainRoot);
    }
  }

  function rerenderActiveTab() {
    const outlet = currentOutlet || (typeof document !== 'undefined' ? document.getElementById('view-outlet') : null);
    if (!outlet) return;
    const panelEl = outlet.querySelector('#repro-tab-panel');
    if (!panelEl) {
      host.rerenderCurrentView(false);
      return;
    }
    syncTabsDOM(outlet);
    // Actualizar contadores de la pestaña Agenda
    const agendaBadge = outlet.querySelector('#repro-tab-agenda .repro-tab-badge');
    const agendaCount = buildAgendaData().totalPending;
    const agendaBtn = outlet.querySelector('#repro-tab-agenda');
    if (agendaBtn) {
      if (agendaCount > 0) {
        if (agendaBadge) {
          agendaBadge.textContent = String(agendaCount);
        } else {
          const span = document.createElement('span');
          span.className = 'repro-tab-badge';
          span.textContent = String(agendaCount);
          agendaBtn.appendChild(span);
        }
      } else if (agendaBadge) {
        agendaBadge.remove();
      }
    }
    renderTabPanelContent(panelEl);
  }

  function bindMainRootEvents(mainRoot) {
    if (!mainRoot || boundMainRoot === mainRoot) return;
    boundMainRoot = mainRoot;

    mainRoot.addEventListener('click', (e) => {
      const gotoTabBtn = e.target.closest('[data-goto-tab]');
      if (gotoTabBtn) {
        switchTabInPlace(gotoTabBtn.getAttribute('data-goto-tab'));
        return;
      }

      const openPanelBtn = e.target.closest('[data-open-panel]');
      if (openPanelBtn) {
        const panel = openPanelBtn.getAttribute('data-open-panel');
        if (state.activePanel === panel) {
          confirmDiscardIfDirty(() => closeActivePanel());
          return;
        }
        confirmDiscardIfDirty(() => openPanel(panel));
        return;
      }

      const openPaBtn = e.target.closest('[data-open-pa]');
      if (openPaBtn) {
        const eventoTipo = openPaBtn.getAttribute('data-open-pa') === TIPOS.ABORTO ? TIPOS.ABORTO : TIPOS.PARTO;
        confirmDiscardIfDirty(() => openPanel('parto-aborto-form', { eventoTipo }));
        return;
      }

      if (e.target.closest('[data-action="repro-cancel-panel"]')) {
        confirmDiscardIfDirty(() => closeActivePanel());
        return;
      }

      const agendaIaBtn = e.target.closest('[data-agenda-ia]');
      if (agendaIaBtn) {
        const animalId = agendaIaBtn.getAttribute('data-agenda-ia');
        const celoId = agendaIaBtn.getAttribute('data-agenda-celo-id') || '';
        confirmDiscardIfDirty(() => {
          switchTabAndOpenPanel('servicios', 'ia-form', { animalId, celoId });
        });
        return;
      }

      const agendaCeloBtn = e.target.closest('[data-agenda-celo]');
      if (agendaCeloBtn) {
        const animalId = agendaCeloBtn.getAttribute('data-agenda-celo');
        confirmDiscardIfDirty(() => {
          switchTabAndOpenPanel('servicios', 'celo-form', { animalId });
        });
        return;
      }

      const agendaDiagBtn = e.target.closest('[data-agenda-diag]');
      if (agendaDiagBtn) {
        const animalId = agendaDiagBtn.getAttribute('data-agenda-diag');
        confirmDiscardIfDirty(() => {
          switchTabAndOpenPanel('palpacion', 'diag-form', { animalId });
        });
        return;
      }

      const pickFemBtn = e.target.closest('[data-pick-female]');
      if (pickFemBtn && state.formDraft) {
        syncDraftFromDOM();
        const animalId = pickFemBtn.getAttribute('data-pick-female');
        state.formDraft.animal_id = animalId;
        state.femalePickerQuery = '';
        if (state.activePanel === 'ia-form') {
          const derived = deriveFemaleReproState(animalId, state.records, state.reproConfig, getTodayLocalISO());
          state.formDraft.celo_id = derived.celoAbierto ? derived.celoAbierto.id : '';
        }
        rerenderActiveTab();
        return;
      }

      if (e.target.closest('[data-action="repro-clear-female"]') && state.formDraft) {
        syncDraftFromDOM();
        state.formDraft.animal_id = '';
        if (state.activePanel === 'ia-form') state.formDraft.celo_id = '';
        state.femalePickerQuery = '';
        rerenderActiveTab();
        return;
      }

      const signoBtn = e.target.closest('[data-toggle-signo]');
      if (signoBtn && state.activePanel === 'celo-form' && state.formDraft) {
        syncDraftFromDOM();
        const sig = signoBtn.getAttribute('data-toggle-signo');
        if (!Array.isArray(state.formDraft.signos)) state.formDraft.signos = [];
        const idx = state.formDraft.signos.indexOf(sig);
        if (idx >= 0) {
          state.formDraft.signos.splice(idx, 1);
          signoBtn.classList.remove('is-active');
          signoBtn.setAttribute('aria-pressed', 'false');
        } else {
          state.formDraft.signos.push(sig);
          signoBtn.classList.add('is-active');
          signoBtn.setAttribute('aria-pressed', 'true');
        }
        return;
      }

      if (e.target.closest('[data-action="repaso-select-all"]') && state.activePanel === 'repaso-form') {
        syncDraftFromDOM();
        const cbs = mainRoot.querySelectorAll('input[data-repaso-female]');
        const ids = [];
        cbs.forEach((cb) => {
          cb.checked = true;
          ids.push(cb.value);
          const row = cb.closest('.bulk-row');
          if (row) row.classList.add('is-selected');
        });
        state.formDraft.hembras_expuestas_ids = ids;
        const cnt = document.getElementById('repro-repaso-fem-count');
        if (cnt) cnt.textContent = String(ids.length);
        refreshLiveLocksAndPreviews();
        return;
      }

      if (e.target.closest('[data-action="repaso-select-none"]') && state.activePanel === 'repaso-form') {
        syncDraftFromDOM();
        mainRoot.querySelectorAll('input[data-repaso-female]').forEach((cb) => {
          cb.checked = false;
          const row = cb.closest('.bulk-row');
          if (row) row.classList.remove('is-selected');
        });
        state.formDraft.hembras_expuestas_ids = [];
        const cnt = document.getElementById('repro-repaso-fem-count');
        if (cnt) cnt.textContent = '0';
        refreshLiveLocksAndPreviews();
        return;
      }

      const closeRepBtn = e.target.closest('[data-open-cerrar-repaso]');
      if (closeRepBtn) {
        const repId = closeRepBtn.getAttribute('data-open-cerrar-repaso');
        confirmDiscardIfDirty(() => openPanel('cerrar-repaso', { repasoId: repId }));
        return;
      }

      const delBtn = e.target.closest('[data-delete-repro]');
      if (delBtn) {
        confirmDeleteReproEvent(delBtn.getAttribute('data-delete-repro'));
        return;
      }

      const servFilterBtn = e.target.closest('[data-serv-filter]');
      if (servFilterBtn) {
        state.serviciosFilter = servFilterBtn.getAttribute('data-serv-filter') || 'todos';
        const wrap = mainRoot.querySelector('#repro-servicios-list');
        if (wrap) wrap.innerHTML = renderServiciosListInner();
        mainRoot.querySelectorAll('[data-serv-filter]').forEach((b) => {
          const active = b.getAttribute('data-serv-filter') === state.serviciosFilter;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        return;
      }

      const palpFilterBtn = e.target.closest('[data-palp-filter]');
      if (palpFilterBtn) {
        state.palpFilter = palpFilterBtn.getAttribute('data-palp-filter') || 'todos';
        const wrap = mainRoot.querySelector('#repro-palp-list');
        if (wrap) wrap.innerHTML = renderPalpListInner();
        mainRoot.querySelectorAll('[data-palp-filter]').forEach((b) => {
          const active = b.getAttribute('data-palp-filter') === state.palpFilter;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
      }
    });

    mainRoot.addEventListener('input', (e) => {
      if (e.target.id === 'repro-female-search') {
        state.femalePickerQuery = e.target.value;
        const listEl = mainRoot.querySelector('#repro-female-results');
        if (listEl) listEl.innerHTML = renderFemalePickerListOnly();
        return;
      }
      if (e.target.id === 'input-repro-serv-search') {
        state.serviciosSearch = e.target.value;
        if (serviciosSearchTimer) clearTimeout(serviciosSearchTimer);
        serviciosSearchTimer = setTimeout(() => {
          const wrap = mainRoot.querySelector('#repro-servicios-list');
          if (wrap) wrap.innerHTML = renderServiciosListInner();
        }, 60);
        return;
      }
      if (e.target.id === 'input-repro-palp-search') {
        state.palpSearch = e.target.value;
        if (palpSearchTimer) clearTimeout(palpSearchTimer);
        palpSearchTimer = setTimeout(() => {
          const wrap = mainRoot.querySelector('#repro-palp-list');
          if (wrap) wrap.innerHTML = renderPalpListInner();
        }, 60);
        return;
      }
      refreshLiveLocksAndPreviews();
    });

    mainRoot.addEventListener('change', (e) => {
      if (e.target.id === 'repro-repaso-lote' && state.activePanel === 'repaso-form' && state.formDraft) {
        syncDraftFromDOM();
        const lote = e.target.value;
        state.formDraft.lote = lote;
        state.formDraft.hembras_expuestas_ids = getActiveFemales()
          .filter((f) => lote && String(f.lote || '').trim() === lote)
          .map((f) => f.id);
        rerenderActiveTab();
        return;
      }
      if (e.target.matches('input[name="repro_pa_tipo"]') && state.activePanel === 'parto-aborto-form' && state.formDraft) {
        syncDraftFromDOM();
        state.formDraft.evento_tipo = e.target.value === TIPOS.ABORTO ? TIPOS.ABORTO : TIPOS.PARTO;
        rerenderActiveTab();
        return;
      }
      if (e.target.matches('input[data-repaso-bull], input[data-repaso-female]')) {
        const row = e.target.closest('.bulk-row');
        if (row) row.classList.toggle('is-selected', e.target.checked);
        syncDraftFromDOM();
        const cnt = document.getElementById('repro-repaso-fem-count');
        if (cnt && state.formDraft) cnt.textContent = String((state.formDraft.hembras_expuestas_ids || []).length);
        refreshLiveLocksAndPreviews();
        return;
      }
      refreshLiveLocksAndPreviews();
    });

    mainRoot.addEventListener('submit', (e) => {
      if (e.target.id === 'form-repro-celo') {
        e.preventDefault();
        handleSaveCelo();
      } else if (e.target.id === 'form-repro-ia') {
        e.preventDefault();
        handleSaveIA();
      } else if (e.target.id === 'form-repro-repaso') {
        e.preventDefault();
        handleSaveRepaso();
      } else if (e.target.id === 'form-repro-cerrar-repaso') {
        e.preventDefault();
        handleSaveCerrarRepaso();
      } else if (e.target.id === 'form-repro-diag') {
        e.preventDefault();
        handleSaveDiag();
      } else if (e.target.id === 'form-repro-pa') {
        e.preventDefault();
        handleSavePartoAborto();
      } else if (e.target.id === 'form-repro-config') {
        e.preventDefault();
        handleSaveConfig();
      }
    });
  }

  /* ========================================================================
     Contrato del Enrutador (app.js)
     ======================================================================== */

  function init(hostApi) {
    if (hostApi && typeof hostApi === 'object') {
      host = Object.assign({}, host, hostApi);
      hasHostRouter = typeof hostApi.navigateToView === 'function';
    }
    if (typeof TERMO.init === 'function') {
      TERMO.init(hostApi);
    }
  }

  function match(viewName) {
    return Object.prototype.hasOwnProperty.call(TAB_BY_VIEW, viewName);
  }

  function onBeforeEnter(viewName, _params, _options) {
    const tab = TAB_BY_VIEW[viewName];
    if (tab) {
      if (state.activeTab === 'termo' && tab.id !== 'termo' && typeof TERMO.teardown === 'function') {
        TERMO.teardown(viewName);
      }
      state.activeTab = tab.id;
    }
    if (state.quickActionPending) {
      state.quickActionPending = false;
    } else {
      if (!(_options && _options.keepEditing)) {
        discardUnsavedChanges();
      }
      state.quickReturnAnimalId = null;
      state.notice = '';
    }
    syncAnimalsSnapshot();
    if (typeof TERMO.onBeforeEnter === 'function') {
      TERMO.onBeforeEnter(viewName, _params, _options);
    }
  }

  function renderView(viewName, _params, outletArg) {
    const outlet = outletArg || (typeof document !== 'undefined' ? document.getElementById('view-outlet') : null);
    if (!outlet) return;
    currentOutlet = outlet;
    syncAnimalsSnapshot();

    if (viewName && TAB_BY_VIEW[viewName]) {
      state.activeTab = TAB_BY_VIEW[viewName].id;
    }

    if (outlet.querySelector('.repro-tabs') && outlet.querySelector('#repro-tab-panel')) {
      rerenderActiveTab();
      return;
    }

    const agendaCount = buildAgendaData().totalPending;

    outlet.innerHTML = `
      <div class="ficha-tabs-wrap repro-tabs-wrap">
        <div class="ficha-tabs repro-tabs" role="tablist" aria-label="Secciones de Reproducción">
          ${TABS.map((t) => {
            const active = t.id === state.activeTab;
            const badge = t.id === 'agenda' && agendaCount > 0 ? `<span class="repro-tab-badge">${agendaCount}</span>` : '';
            return `
              <button
                type="button"
                id="repro-tab-${esc(t.id)}"
                class="ficha-tab repro-tab${active ? ' is-active' : ''}"
                role="tab"
                aria-selected="${active ? 'true' : 'false'}"
                aria-controls="repro-tab-panel"
                data-repro-tab="${esc(t.id)}"
              >
                <span>${esc(t.label)}</span>${badge}
              </button>
            `;
          }).join('')}
        </div>
      </div>
      <div id="repro-tab-panel" role="tabpanel" aria-labelledby="repro-tab-${esc(state.activeTab)}"></div>
    `;

    syncTabsDOM(outlet);
    const panelEl = outlet.querySelector('#repro-tab-panel');
    if (panelEl) {
      renderTabPanelContent(panelEl);
    }
  }

  function bindViewEvents(_viewName, _params, outletArg) {
    const outlet = outletArg || (typeof document !== 'undefined' ? document.getElementById('view-outlet') : null);
    if (!outlet) return;
    currentOutlet = outlet;

    const tabsBar = outlet.querySelector('.repro-tabs');
    if (tabsBar && tabsBar.getAttribute('data-repro-tabs-bound') !== '1') {
      tabsBar.setAttribute('data-repro-tabs-bound', '1');
      tabsBar.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-repro-tab]');
        if (!btn) return;
        const nextTab = btn.getAttribute('data-repro-tab');
        if (nextTab) switchTabInPlace(nextTab);
      });
    }
  }

  function teardown(nextViewName) {
    if (serviciosSearchTimer) {
      clearTimeout(serviciosSearchTimer);
      serviciosSearchTimer = null;
    }
    if (palpSearchTimer) {
      clearTimeout(palpSearchTimer);
      palpSearchTimer = null;
    }
    if (!nextViewName || !match(nextViewName)) {
      discardUnsavedChanges();
      state.quickReturnAnimalId = null;
      state.quickActionPending = false;
    }
    boundMainRoot = null;
    currentOutlet = null;
    if (typeof TERMO.teardown === 'function') {
      TERMO.teardown(nextViewName);
    }
  }

  function parseHash(rawHash) {
    if (rawHash === 'repro' || rawHash === 'repro-agenda') {
      return { view: 'repro-agenda', params: {} };
    }
    if (rawHash === 'repro-celos' || rawHash === 'repro-servicios') {
      return { view: 'repro-celos', params: {} };
    }
    if (rawHash === 'repro-palpaciones' || rawHash === 'repro-palpacion') {
      return { view: 'repro-palpaciones', params: {} };
    }
    if (rawHash === 'repro-termo') {
      return { view: 'repro-termo', params: {} };
    }
    return null;
  }

  function restoreRouteState(viewName, params) {
    const tab = TAB_BY_VIEW[viewName];
    if (tab) {
      if (state.activeTab === 'termo' && tab.id !== 'termo' && typeof TERMO.teardown === 'function') {
        TERMO.teardown(viewName);
      }
      state.activeTab = tab.id;
    }
    return { view: viewName, params: params || {} };
  }

  async function onAfterDataSync() {
    await Promise.all([
      reloadFromDB(),
      typeof TERMO.onAfterDataSync === 'function' ? TERMO.onAfterDataSync() : Promise.resolve()
    ]);
  }

  global.CG_REPRODUCCION = Object.freeze({
    id: 'reproduccion',
    TIPOS,
    TABS,
    match,
    init,
    bootstrap: () => ensureLoaded(true),
    onAfterDataSync,
    onBeforeEnter,
    restoreRouteState,
    reloadFromDB,
    renderView,
    bindViewEvents,
    teardown,
    hasUnsavedChanges,
    discardUnsavedChanges,
    parseHash,
    // Integración con Ficha del Animal (hato.js)
    renderAnimalCicloHTML,
    bindAnimalCicloEvents,
    prepareAnimalQuickAction,
    // Funciones puras exportadas para verificación y pruebas
    getTodayLocalISO,
    getCurrentLocalFranja,
    parseLocalDateParts,
    diffCalendarDays,
    addCalendarDays,
    normalizeIdentityToken,
    computeAmPmWindow,
    isRepasoActivo,
    deriveFemaleReproState,
    evaluateReproLocks,
    buildAgendaData
  });
})(typeof window !== 'undefined' ? window : globalThis);
