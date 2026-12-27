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

  const ANALYTICS = global.CG_REPRO_ANALYTICS;
  if (!ANALYTICS) {
    throw new Error('El módulo de cálculos reproductivos (CG_REPRO_ANALYTICS) no está disponible para Reproducción.');
  }

  const IATF = global.CG_IATF;
  if (!IATF) {
    throw new Error('El módulo de protocolos IATF (CG_IATF) no está disponible para Reproducción.');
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
    ABORTO: 'aborto',
    PROTOCOLO_IATF: 'protocolo_iatf'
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
  const REPRO_CALF_MODAL_OVERLAY_TYPE = 'repro-calf-modal';

  const GESTACION_PRESETS = Object.freeze([
    { days: 289, label: '289 d', sub: 'Simmental × Cebú' },
    { days: 292, label: '292 d', sub: 'Brahman / Cebú' },
    { days: 283, label: '283 d', sub: 'Europeo' }
  ]);

  const PARTO_RESULTADOS = Object.freeze({
    viva: 'Cría viva',
    muerta: 'Cría muerta',
    mellizos: 'Mellizos'
  });

  const PARTO_TIPOS = Object.freeze({
    normal: 'Normal',
    asistido: 'Asistido',
    distocia: 'Distocia'
  });

  const SIN_LOTE_TOKEN = '__SIN_LOTE__';

  const FALLBACK_BREED_OPTIONS = Object.freeze([
    'Brahman',
    'Cebú',
    'Simmental',
    'Cruce Simmental x Cebú',
    'Cruce Comercial'
  ]);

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
    activePanel: null, // null | 'celo-form' | 'ia-form' | 'repaso-form' | 'cerrar-repaso' | 'diag-form' | 'palp-masiva' | 'parto-aborto-form' | 'config-form'
    quickReturnAnimalId: null,
    quickActionPending: false,
    closingRepasoId: null,
    formDraft: null,
    formInitialSnapshot: '',
    formError: '',
    isSaving: false,
    isDeleting: false,
    femalePickerQuery: '',

    // Seguimiento post-parto y modal de cría
    recentPartoId: null,
    calfModal: null,

    // Indicadores reproductivos (KPIs)
    kpisOpen: false,
    kpiPeriod: '90d',
    kpiLote: 'Todos',

    // Avisos transitorios
    notice: ''
  };

  let serviciosSearchTimer = null;
  let palpSearchTimer = null;
  let bulkSearchTimer = null;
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
    if (n === 'dudosa' || n === 'dudoso' || n === 'rechequeo' || n === 're-chequeo') return 'dudosa';
    return '';
  }

  function isDiagPositivo(event) {
    return Boolean(event && event.tipo === TIPOS.DIAGNOSTICO && normalizeDiagResult(event.resultado) === 'prenada');
  }

  function isDiagVacio(event) {
    return Boolean(event && event.tipo === TIPOS.DIAGNOSTICO && normalizeDiagResult(event.resultado) === 'vacia');
  }

  function isDiagDudosa(event) {
    return Boolean(event && event.tipo === TIPOS.DIAGNOSTICO && normalizeDiagResult(event.resultado) === 'dudosa');
  }

  function convertFetalAgeToDays(rawValue, unit) {
    const rawStr = String(rawValue === null || typeof rawValue === 'undefined' ? '' : rawValue).trim();
    if (!rawStr) {
      return { empty: true, valid: true, days: null, error: '' };
    }
    const normalized = rawStr.replace(',', '.');
    const parsed = Number(normalized);
    if (unit === 'meses') {
      if (!Number.isFinite(parsed) || parsed <= 0) {
        return {
          empty: false,
          valid: false,
          days: null,
          error: 'La edad fetal en meses debe equivaler a entre 1 y 320 días (1 mes = 30 días).'
        };
      }
      const days = Math.round(parsed * 30);
      if (days < 1 || days > 320) {
        return {
          empty: false,
          valid: false,
          days: null,
          error: 'La edad fetal en meses debe equivaler a entre 1 y 320 días (1 mes = 30 días).'
        };
      }
      return { empty: false, valid: true, days, error: '' };
    }
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 1 || parsed > 320) {
      return {
        empty: false,
        valid: false,
        days: null,
        error: 'Los días de gestación deben ser un entero entre 1 y 320.'
      };
    }
    return { empty: false, valid: true, days: parsed, error: '' };
  }

  function formatServiceShortLabel(ev) {
    if (!ev) return '';
    if (ev.tipo === TIPOS.IA) {
      const bull = [ev.toro_nombre || '', ev.toro_codigo ? `(${ev.toro_codigo})` : ''].filter(Boolean).join(' ').trim();
      return `IA del ${formatDateDisplay(ev.fecha)}${bull ? ` · ${bull}` : ''}`;
    }
    if (ev.tipo === TIPOS.REPASO) {
      const endTxt = ev.fecha_salida ? ` a ${formatDateShort(ev.fecha_salida)}` : ' (activo)';
      return `Repaso ${ev.lote ? `(${ev.lote}) ` : ''}desde ${formatDateShort(ev.fecha)}${endTxt}`;
    }
    return '';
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
     Estado Reproductivo Derivado, Cruce de Servicios y Paternidad (puras)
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

  function findCompatibleServiceForDiag(animalId, diagFecha, diasGestacion, reproRecords) {
    const emptyRes = {
      service: null,
      servicio_id: null,
      servicio_tipo: '',
      fecha_concepcion_sugerida: (parseLocalDateParts(diagFecha) && Number.isInteger(diasGestacion) && diasGestacion >= 1 && diasGestacion <= 320)
        ? addCalendarDays(diagFecha, -diasGestacion)
        : '',
      dias_desde_servicio: null,
      delta_dias: null,
      label: ''
    };
    if (!animalId || !parseLocalDateParts(diagFecha)) {
      return emptyRes;
    }

    const events = getEventsForFemale(animalId, reproRecords)
      .filter((e) => e && e.fecha && parseLocalDateParts(e.fecha) && e.fecha <= diagFecha);

    const openServices = [];
    for (let i = 0; i < events.length; i += 1) {
      const ev = events[i];
      if (ev.tipo !== TIPOS.IA && ev.tipo !== TIPOS.REPASO) continue;
      const closed = events.slice(i + 1).some((after) => {
        if (after.tipo === TIPOS.PARTO || after.tipo === TIPOS.ABORTO || isDiagVacio(after)) {
          return true;
        }
        if (after.tipo === TIPOS.CELO && !(ev.tipo === TIPOS.IA && ev.celo_id && ev.celo_id === after.id)) {
          return true;
        }
        return false;
      });
      if (!closed) {
        openServices.push({ ev, idx: i });
      }
    }

    if (openServices.length === 0) {
      return emptyRes;
    }

    const hasValidAge = Number.isInteger(diasGestacion) && diasGestacion >= 1 && diasGestacion <= 320;
    let chosen = null;

    if (hasValidAge) {
      const estConception = addCalendarDays(diagFecha, -diasGestacion);
      const matches = [];
      openServices.forEach(({ ev, idx }) => {
        let delta = null;
        if (ev.tipo === TIPOS.IA) {
          const d = diffCalendarDays(ev.fecha, estConception);
          if (d !== null) delta = Math.abs(d);
        } else if (ev.tipo === TIPOS.REPASO) {
          const repEnd = (ev.fecha_salida && parseLocalDateParts(ev.fecha_salida) && ev.fecha_salida <= diagFecha)
            ? ev.fecha_salida
            : diagFecha;
          if (estConception >= ev.fecha && estConception <= repEnd) {
            delta = 0;
          } else if (estConception < ev.fecha) {
            delta = diffCalendarDays(estConception, ev.fecha);
          } else {
            delta = diffCalendarDays(repEnd, estConception);
          }
        }
        if (delta !== null && delta <= 15) {
          matches.push({ ev, idx, delta });
        }
      });

      if (matches.length > 0) {
        matches.sort((a, b) => {
          if (a.delta !== b.delta) return a.delta - b.delta;
          if (a.ev.tipo !== b.ev.tipo) return a.ev.tipo === TIPOS.IA ? -1 : 1;
          return compareEventsAsc(b.ev, a.ev);
        });
        chosen = matches[0];
      }
    } else {
      const recent = openServices
        .map(({ ev, idx }) => ({
          ev,
          idx,
          daysSince: diffCalendarDays(ev.fecha, diagFecha)
        }))
        .filter((item) => item.daysSince !== null && item.daysSince >= 0 && item.daysSince <= 320);

      if (recent.length > 0) {
        recent.sort((a, b) => {
          const cmp = compareEventsAsc(b.ev, a.ev);
          if (cmp !== 0) return cmp;
          if (a.ev.tipo !== b.ev.tipo) return a.ev.tipo === TIPOS.IA ? -1 : 1;
          return 0;
        });
        chosen = { ev: recent[0].ev, idx: recent[0].idx, delta: null };
      }
    }

    if (!chosen) {
      return emptyRes;
    }

    const service = chosen.ev;
    const diasDesde = diffCalendarDays(service.fecha, diagFecha);
    let fechaConcepcionSug = '';
    if (service.tipo === TIPOS.IA) {
      fechaConcepcionSug = service.fecha;
    } else if (hasValidAge) {
      fechaConcepcionSug = addCalendarDays(diagFecha, -diasGestacion);
    } else {
      fechaConcepcionSug = service.fecha;
    }

    return {
      service,
      servicio_id: service.id,
      servicio_tipo: service.tipo,
      fecha_concepcion_sugerida: fechaConcepcionSug,
      dias_desde_servicio: diasDesde,
      delta_dias: chosen.delta,
      label: formatServiceShortLabel(service)
    };
  }

  function computeDiagCalc(animalId, diagFecha, edadValor, edadUnidad, diasGestRazaRaw, useLinkedService, manualFpp, isFppManual, reproRecords, reproConfig) {
    const cfg = DB.normalizeReproConfig(reproConfig);
    const gestRazaNum = Number(diasGestRazaRaw);
    const diasGestacionRaza = (Number.isFinite(gestRazaNum) && Math.trunc(gestRazaNum) >= 1)
      ? Math.trunc(gestRazaNum)
      : cfg.dias_gestacion_default;

    const ageResult = convertFetalAgeToDays(edadValor, edadUnidad);
    const ageDaysForMatch = (ageResult.valid && !ageResult.empty) ? ageResult.days : null;
    const compatible = findCompatibleServiceForDiag(animalId, diagFecha, ageDaysForMatch, reproRecords);
    const linked = Boolean(useLinkedService !== false && compatible.service);

    let fechaConcepcion = '';
    if (linked && compatible.servicio_tipo === TIPOS.IA && compatible.service && compatible.service.fecha) {
      fechaConcepcion = compatible.service.fecha;
    } else if (parseLocalDateParts(diagFecha) && ageDaysForMatch !== null) {
      fechaConcepcion = addCalendarDays(diagFecha, -ageDaysForMatch);
    } else if (linked && compatible.fecha_concepcion_sugerida) {
      fechaConcepcion = compatible.fecha_concepcion_sugerida;
    }

    let fppAuto = '';
    if (fechaConcepcion && parseLocalDateParts(fechaConcepcion)) {
      fppAuto = addCalendarDays(fechaConcepcion, diasGestacionRaza);
    }

    const fpp = (isFppManual && parseLocalDateParts(manualFpp))
      ? String(manualFpp).trim()
      : fppAuto;
    const fppMin = fpp ? addCalendarDays(fpp, -7) : '';
    const fppMax = fpp ? addCalendarDays(fpp, 7) : '';

    return {
      ageResult,
      compatible,
      linked,
      diasGestacion: ageDaysForMatch !== null ? ageDaysForMatch : (linked && compatible.dias_desde_servicio !== null && compatible.dias_desde_servicio >= 1 && compatible.dias_desde_servicio <= 320 ? compatible.dias_desde_servicio : null),
      fechaConcepcion,
      diasGestacionRaza,
      fppAuto,
      fpp,
      fppMin,
      fppMax
    };
  }

  function getPartoLimitsAndSlots(parto) {
    const criasIds = (parto && Array.isArray(parto.crias_ids))
      ? parto.crias_ids.filter((id) => typeof id === 'string' && id.trim() !== '')
      : [];
    const hasResultado = Boolean(parto && typeof parto.resultado === 'string' && parto.resultado.trim() !== '');
    const resultado = hasResultado ? parto.resultado.trim() : '';
    if (resultado === 'muerta') {
      return { maxCrias: 0, criasIds, resultado, isLegacy: false, canCreate: false };
    }
    const maxCrias = resultado === 'mellizos' ? 2 : 1;
    return {
      maxCrias,
      criasIds,
      resultado,
      isLegacy: !hasResultado,
      canCreate: criasIds.length < maxCrias
    };
  }

  function formatIaFatherText(iaRec) {
    if (!iaRec) return '';
    const codigo = String(iaRec.toro_codigo || '').trim();
    const nombre = String(iaRec.toro_nombre || '').trim();
    if (codigo && nombre) {
      const cNorm = normalizeIdentityToken(codigo);
      const nNorm = normalizeIdentityToken(nombre);
      if (cNorm && nNorm && cNorm === nNorm) return nombre;
      return `${codigo} ${nombre}`;
    }
    return codigo || nombre || '';
  }

  function formatFatherShortFromAnimal(bullObj) {
    if (!bullObj) return '';
    const chap = String(bullObj.chapeta || '').trim();
    const nom = String(bullObj.nombre || '').trim();
    if (!chap && !nom) return '';
    if (!chap) return nom;
    return `#${chap}${nom ? ` ${nom}` : ''}`;
  }

  function formatBullFatherText(bullId, repasoRec, animalsById) {
    if (bullId && animalsById && typeof animalsById.get === 'function') {
      const bull = animalsById.get(bullId);
      if (bull) {
        const lbl = formatFatherShortFromAnimal(bull);
        if (lbl) return lbl;
      }
    }
    if (repasoRec && Array.isArray(repasoRec.toros)) {
      const snap = repasoRec.toros.find((t) => t && t.id === bullId);
      if (snap) {
        const lbl = formatFatherShortFromAnimal(snap);
        if (lbl) return lbl;
      }
    }
    return '';
  }

  function resolveCalvingPaternity(animalId, partoFecha, reproRecords, animalsById, excludeEventId = null) {
    const unconfirmed = (motivo) => ({
      origen: 'sin_confirmar',
      padre_id: '',
      padre_texto: '',
      servicio_id: null,
      lote_pajilla_id: null,
      motivo: motivo || 'Padre sin confirmar automáticamente (puedes ingresarlo manualmente)'
    });

    if (!animalId || !parseLocalDateParts(partoFecha)) {
      return unconfirmed();
    }

    const allRecords = Array.isArray(reproRecords) ? reproRecords : [];
    const events = getEventsForFemale(animalId, allRecords)
      .filter((e) => (
        e.id !== excludeEventId &&
        e.fecha &&
        parseLocalDateParts(e.fecha) &&
        e.fecha <= partoFecha &&
        !(e.fecha === partoFecha && (e.tipo === TIPOS.PARTO || e.tipo === TIPOS.ABORTO))
      ));

    // Delimitar ciclo actual tras el último parto o aborto previo
    let lastResetIdx = -1;
    for (let i = events.length - 1; i >= 0; i -= 1) {
      if (events[i].tipo === TIPOS.PARTO || events[i].tipo === TIPOS.ABORTO) {
        lastResetIdx = i;
        break;
      }
    }
    const cycleEvents = lastResetIdx >= 0 ? events.slice(lastResetIdx + 1) : events;

    const resolveFromService = (srv) => {
      if (!srv) return unconfirmed();
      if (srv.tipo === TIPOS.IA) {
        const padreTexto = formatIaFatherText(srv);
        if (!padreTexto) return unconfirmed();
        return {
          origen: 'ia',
          padre_id: '',
          padre_texto: padreTexto,
          servicio_id: srv.id,
          lote_pajilla_id: srv.lote_pajilla_id || null,
          motivo: `Resuelto desde IA del ${formatDateDisplay(srv.fecha)}`
        };
      }
      if (srv.tipo === TIPOS.REPASO) {
        const toroIds = Array.isArray(srv.toro_ids)
          ? srv.toro_ids.filter((id) => typeof id === 'string' && id.trim() !== '')
          : [];
        if (toroIds.length === 1) {
          const bullId = toroIds[0];
          return {
            origen: 'repaso_unico',
            padre_id: bullId,
            padre_texto: formatBullFatherText(bullId, srv, animalsById),
            servicio_id: srv.id,
            lote_pajilla_id: null,
            motivo: `Resuelto desde repaso con toro único desde ${formatDateDisplay(srv.fecha)}`
          };
        }
        return unconfirmed();
      }
      return unconfirmed();
    };

    const matchesRepasoWindow = (rep, winMin, winMax) => {
      if (!rep || !parseLocalDateParts(rep.fecha)) return false;
      const repEnd = (rep.fecha_salida && parseLocalDateParts(rep.fecha_salida) && rep.fecha_salida <= partoFecha)
        ? rep.fecha_salida
        : partoFecha;
      return rep.fecha <= winMax && repEnd >= winMin;
    };

    // Paso 1: diagnóstico positivo vigente cerrado por este parto con servicio_id válido (ventana 250..320 d)
    let lastPosIdx = -1;
    for (let i = cycleEvents.length - 1; i >= 0; i -= 1) {
      if (isDiagPositivo(cycleEvents[i])) {
        lastPosIdx = i;
        break;
      }
    }
    if (lastPosIdx >= 0) {
      const closedByVacio = cycleEvents.slice(lastPosIdx + 1).some((after) => isDiagVacio(after));
      if (!closedByVacio) {
        const activeDiag = cycleEvents[lastPosIdx];
        if (activeDiag.servicio_id) {
          const linked = allRecords.find((r) => r && r.deleted !== true && r.id === activeDiag.servicio_id) || null;
          if (linked) {
            const belongsToMother = linked.tipo === TIPOS.IA
              ? linked.animal_id === animalId
              : (linked.tipo === TIPOS.REPASO && Array.isArray(linked.hembras_expuestas_ids) && linked.hembras_expuestas_ids.includes(animalId));
            if (belongsToMother && parseLocalDateParts(linked.fecha)) {
              const winMinWide = addCalendarDays(partoFecha, -320);
              const winMaxWide = addCalendarDays(partoFecha, -250);
              let inWideWindow = false;
              if (linked.tipo === TIPOS.IA) {
                const days = diffCalendarDays(linked.fecha, partoFecha);
                inWideWindow = days !== null && days >= 250 && days <= 320;
              } else if (linked.tipo === TIPOS.REPASO) {
                inWideWindow = matchesRepasoWindow(linked, winMinWide, winMaxWide);
              }
              if (inWideWindow) {
                return resolveFromService(linked);
              }
            }
          }
        }
      }
    }

    // Paso 2: servicios no borrados del ciclo en ventana fisiológica 265..310 d antes del parto
    const winMin = addCalendarDays(partoFecha, -310);
    const winMax = addCalendarDays(partoFecha, -265);
    const compatible = cycleEvents.filter((ev) => {
      if (ev.tipo === TIPOS.IA) {
        return ev.fecha >= winMin && ev.fecha <= winMax;
      }
      if (ev.tipo === TIPOS.REPASO) {
        return matchesRepasoWindow(ev, winMin, winMax);
      }
      return false;
    });

    if (compatible.length !== 1) {
      return unconfirmed();
    }

    return resolveFromService(compatible[0]);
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

    // Diagnóstico dudoso vigente (sin diagnóstico positivo/vacío, parto ni aborto posterior)
    let lastDudosaIdx = -1;
    for (let i = events.length - 1; i >= 0; i -= 1) {
      if (isDiagDudosa(events[i])) {
        lastDudosaIdx = i;
        break;
      }
    }
    let ultimaDudosaActiva = null;
    if (lastDudosaIdx >= 0) {
      const closedDudosa = events.slice(lastDudosaIdx + 1).some((e) => (
        isDiagPositivo(e) ||
        isDiagVacio(e) ||
        e.tipo === TIPOS.PARTO ||
        e.tipo === TIPOS.ABORTO
      ));
      if (!closedDudosa) {
        ultimaDudosaActiva = events[lastDudosaIdx];
      }
    }
    const tieneDudosaPendiente = Boolean(!isPrenada && ultimaDudosaActiva);
    const diagnosticoDudoso = tieneDudosaPendiente ? ultimaDudosaActiva : null;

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

    // 3. Servida: IA sin celo, diagnóstico definitivo (preñada/vacía), parto o aborto posterior
    // Nota: un diagnóstico 'dudosa' NO cierra la IA previa.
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
        isDiagPositivo(after) ||
        isDiagVacio(after) ||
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
    } else if (estado === 'prenada' && activeDiag && activeDiag.servicio_id) {
      const linkedSrv = events.find((e) => e.id === activeDiag.servicio_id) || null;
      if (linkedSrv && parseLocalDateParts(linkedSrv.fecha)) {
        diasDesdeServicio = diffCalendarDays(linkedSrv.fecha, today);
      }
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

    // Pendientes de diagnóstico (IA servida, repaso sin diag definitivo, o evaluación dudosa vigente)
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

      // Buscar último repaso (activo o cerrado) sin diagnóstico definitivo, parto o aborto posterior
      let lastRepasoIdx = -1;
      for (let i = events.length - 1; i >= 0; i -= 1) {
        if (events[i].tipo === TIPOS.REPASO) {
          lastRepasoIdx = i;
          break;
        }
      }
      if (lastRepasoIdx >= 0) {
        const closedRepaso = events.slice(lastRepasoIdx + 1).some((after) => (
          isDiagPositivo(after) ||
          isDiagVacio(after) ||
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
      } else if (tieneDudosaPendiente && ultimaDudosaActiva) {
        const daysDud = diffCalendarDays(ultimaDudosaActiva.fecha, today);
        pendienteRef = {
          source: 'dudosa',
          event: ultimaDudosaActiva,
          fecha: ultimaDudosaActiva.fecha,
          days: daysDud !== null && daysDud >= 0 ? daysDud : 0
        };
      }
    }

    const pendienteDiagnostico = Boolean(pendienteRef);
    const listaEco = Boolean(pendienteRef && (pendienteRef.source === 'dudosa' || pendienteRef.days >= cfg.dias_diagnostico_eco));
    const listaPalp = Boolean(pendienteRef && (pendienteRef.source === 'dudosa' || pendienteRef.days >= cfg.dias_diagnostico_palp));

    // Puerperio desde el último parto <= hoy
    const ultimoParto = getLatestPartoBefore(events, today);
    const diasDesdeParto = ultimoParto ? diffCalendarDays(ultimoParto.fecha, today) : null;
    const enPuerperio = Boolean(
      ultimoParto &&
      diasDesdeParto !== null &&
      diasDesdeParto >= 0 &&
      diasDesdeParto < cfg.dias_puerperio_min
    );

    // Fecha probable de parto, ventana ±7 d, edad fetal actual y días faltantes al parto
    let fppEstimada = '';
    let fppMin = '';
    let fppMax = '';
    let diasFaltantesParto = null;
    let edadFetalActualDias = null;
    let diasGestacionRaza = cfg.dias_gestacion_default;

    if (isPrenada && activeDiag) {
      if (activeDiag.dias_gestacion_raza && Number.isFinite(Number(activeDiag.dias_gestacion_raza)) && Math.trunc(Number(activeDiag.dias_gestacion_raza)) >= 1) {
        diasGestacionRaza = Math.trunc(Number(activeDiag.dias_gestacion_raza));
      }

      if (typeof activeDiag.fpp === 'string' && parseLocalDateParts(activeDiag.fpp)) {
        fppEstimada = activeDiag.fpp.trim();
      } else if (typeof activeDiag.fecha_concepcion_estimada === 'string' && parseLocalDateParts(activeDiag.fecha_concepcion_estimada)) {
        fppEstimada = addCalendarDays(activeDiag.fecha_concepcion_estimada.trim(), diasGestacionRaza);
      } else if (activeDiag.dias_gestacion && Number.isFinite(Number(activeDiag.dias_gestacion))) {
        const rem = diasGestacionRaza - Math.trunc(Number(activeDiag.dias_gestacion));
        fppEstimada = addCalendarDays(activeDiag.fecha, rem);
      } else if (iaRefPrenada) {
        fppEstimada = addCalendarDays(iaRefPrenada.fecha, diasGestacionRaza);
      }

      if (fppEstimada) {
        fppMin = addCalendarDays(fppEstimada, -7);
        fppMax = addCalendarDays(fppEstimada, 7);
        diasFaltantesParto = diffCalendarDays(today, fppEstimada);
      }

      if (typeof activeDiag.fecha_concepcion_estimada === 'string' && parseLocalDateParts(activeDiag.fecha_concepcion_estimada)) {
        const diffConc = diffCalendarDays(activeDiag.fecha_concepcion_estimada.trim(), today);
        if (diffConc !== null && diffConc >= 0) {
          edadFetalActualDias = diffConc;
        }
      } else if (activeDiag.dias_gestacion && Number.isFinite(Number(activeDiag.dias_gestacion))) {
        const elap = diffCalendarDays(activeDiag.fecha, today);
        if (elap !== null) {
          edadFetalActualDias = Math.max(0, Math.trunc(Number(activeDiag.dias_gestacion)) + elap);
        }
      } else if (iaRefPrenada) {
        const diffIa = diffCalendarDays(iaRefPrenada.fecha, today);
        if (diffIa !== null && diffIa >= 0) {
          edadFetalActualDias = diffIa;
        }
      } else if (diasFaltantesParto !== null) {
        edadFetalActualDias = Math.max(0, diasGestacionRaza - diasFaltantesParto);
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
      fppMin,
      fppMax,
      diasFaltantesParto,
      edadFetalActualDias,
      diasGestacionRaza,
      tieneDudosaPendiente,
      diagnosticoDudoso,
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
      const cfg = DB.normalizeReproConfig(state.reproConfig);
      return {
        animal_id: animalId,
        fecha: today,
        metodo: 'eco',
        resultado: 'prenada',
        edad_unidad: 'dias',
        edad_valor: '',
        dias_gestacion_raza: cfg.dias_gestacion_default,
        fpp: '',
        fpp_manual: false,
        use_linked_service: true,
        notas: ''
      };
    }

    if (panel === 'palp-masiva') {
      return {
        fecha: today,
        metodo: 'palpacion',
        lote: 'Todos',
        scope: 'pendientes',
        search: '',
        entries: {}
      };
    }

    if (panel === 'parto-aborto-form') {
      return {
        evento_tipo: options.eventoTipo === TIPOS.ABORTO ? TIPOS.ABORTO : TIPOS.PARTO,
        animal_id: animalId,
        fecha: today,
        resultado: 'viva',
        tipo_parto: 'normal',
        cria_sexo_1: 'Hembra',
        cria_sexo_2: 'Hembra',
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
      const ev = val('repro-diag-edad-valor');
      const fpp = val('repro-diag-fpp');
      const n = val('repro-diag-notas');
      const met = document.querySelector('input[name="repro_diag_metodo"]:checked');
      const res = document.querySelector('input[name="repro_diag_resultado"]:checked');
      const srvCb = document.getElementById('repro-diag-use-service');
      if (f !== null) d.fecha = f;
      if (ev !== null) d.edad_valor = ev;
      if (fpp !== null && d.fpp_manual) d.fpp = fpp;
      if (n !== null) d.notas = n;
      if (met) d.metodo = met.value;
      if (res) d.resultado = res.value;
      if (srvCb) d.use_linked_service = srvCb.checked;
      return;
    }

    if (state.activePanel === 'palp-masiva') {
      const f = val('repro-bulk-fecha');
      const lote = val('repro-bulk-lote');
      const srch = val('repro-bulk-search');
      const met = document.querySelector('input[name="repro_bulk_metodo"]:checked');
      if (f !== null) d.fecha = f;
      if (lote !== null) d.lote = lote;
      if (srch !== null) d.search = srch;
      if (met) d.metodo = met.value;
      if (d.entries && typeof d.entries === 'object') {
        document.querySelectorAll('[data-bulk-age-val]').forEach((inp) => {
          const aid = inp.getAttribute('data-animal-id');
          if (aid && d.entries[aid]) d.entries[aid].edad_valor = inp.value;
        });
        document.querySelectorAll('[data-bulk-fpp]').forEach((inp) => {
          const aid = inp.getAttribute('data-animal-id');
          if (aid && d.entries[aid] && d.entries[aid].fpp_manual) d.entries[aid].fpp = inp.value;
        });
        document.querySelectorAll('[data-bulk-notas]').forEach((inp) => {
          const aid = inp.getAttribute('data-animal-id');
          if (aid && d.entries[aid]) d.entries[aid].notas = inp.value;
        });
        document.querySelectorAll('[data-bulk-use-service]').forEach((cb) => {
          const aid = cb.getAttribute('data-animal-id');
          if (aid && d.entries[aid]) d.entries[aid].use_linked_service = cb.checked;
        });
      }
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
    if (hasCalfModalUnsavedChanges()) {
      return true;
    }
    if (state.activeTab === 'termo' && typeof TERMO.hasUnsavedChanges === 'function' && TERMO.hasUnsavedChanges()) {
      return true;
    }
    if (state.activePanel === 'iatf-form' || state.activePanel === 'iatf-exec') {
      return Boolean(IATF.hasUnsavedChanges(state.activePanel));
    }
    if (!state.activePanel || !state.formDraft) return false;
    if (state.activePanel === 'palp-masiva') {
      return Boolean(state.formDraft.entries && Object.keys(state.formDraft.entries).length > 0);
    }
    syncDraftFromDOM();
    return buildSnapshot(state.activePanel, state.formDraft) !== state.formInitialSnapshot;
  }

  function discardUnsavedChanges() {
    discardCalfModalChanges();
    IATF.discardUnsavedChanges();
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
    if (state.activePanel === 'iatf-form' || state.activePanel === 'iatf-exec') {
      IATF.discardUnsavedChanges();
    }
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

    if (panel === 'iatf-form') {
      IATF.createDraft();
      state.formDraft = null;
      state.formInitialSnapshot = '';
    } else if (panel === 'iatf-exec') {
      const ex = IATF.initExecState(
        options.protocoloId || '',
        typeof options.stepIndex === 'number' ? options.stepIndex : null
      );
      if (!ex) {
        state.activePanel = null;
        return;
      }
      state.formDraft = null;
      state.formInitialSnapshot = '';
    } else {
      IATF.discardUnsavedChanges();
      state.formDraft = createDraftForPanel(panel, options);
      state.formInitialSnapshot = buildSnapshot(panel, state.formDraft);
    }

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
        'palp-masiva': 'repro-bulk-lote',
        'parto-aborto-form': 'repro-female-search',
        'config-form': 'repro-cfg-puerperio',
        'iatf-form': 'iatf-nombre',
        'iatf-exec': 'iatf-exec-search'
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

  function getEffectiveReproConfig() {
    if (TERMO && typeof TERMO.getReproConfig === 'function') {
      const freshCfg = TERMO.getReproConfig();
      if (freshCfg && typeof freshCfg === 'object') {
        return DB.normalizeReproConfig(Object.assign({}, state.reproConfig, freshCfg));
      }
    }
    return DB.normalizeReproConfig(state.reproConfig);
  }

  function buildAgendaData() {
    return ANALYTICS.buildUnifiedReproAgenda({
      animals: state.animals,
      reproRecords: state.records,
      reproConfig: getEffectiveReproConfig(),
      termoLotes: getTermoLotes(),
      termoMovimientos: getTermoMovimientos(),
      termoNitrogeno: getTermoNitrogeno(),
      todayISO: getTodayLocalISO(),
      nowFranja: getCurrentLocalFranja(),
      deriveFemaleReproState,
      TERMO
    });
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
     Helpers de Palpación / Ecografía Masiva en Manga (actualización por fila)
     ======================================================================== */

  function countBulkEntries(entries) {
    let prenada = 0;
    let vacia = 0;
    let dudosa = 0;
    if (entries && typeof entries === 'object') {
      Object.keys(entries).forEach((k) => {
        const e = entries[k];
        if (!e) return;
        if (e.resultado === 'prenada') prenada += 1;
        else if (e.resultado === 'vacia') vacia += 1;
        else if (e.resultado === 'dudosa') dudosa += 1;
      });
    }
    return { prenada, vacia, dudosa, total: prenada + vacia + dudosa };
  }

  function getGestacionPresets() {
    const presets = GESTACION_PRESETS.slice();
    const cfgDef = state.reproConfig.dias_gestacion_default;
    if (!presets.some((p) => p.days === cfgDef)) {
      presets.unshift({ days: cfgDef, label: `${cfgDef} d`, sub: 'Predeterminado' });
    }
    return presets;
  }

  function getBulkPalpFemales() {
    const d = state.formDraft;
    if (!d) return [];
    const today = getTodayLocalISO();
    const entries = d.entries && typeof d.entries === 'object' ? d.entries : {};
    const q = normalizeSearchText(d.search || '');
    const loteFilter = d.lote || 'Todos';
    const onlyPendientes = d.scope !== 'todas';

    const list = [];
    getActiveFemales().forEach((f) => {
      if (loteFilter === SIN_LOTE_TOKEN) {
        if ((f.lote || '').trim() !== '') return;
      } else if (loteFilter !== 'Todos') {
        if ((f.lote || '').trim() !== loteFilter) return;
      }
      if (q) {
        const hay = normalizeSearchText([f.chapeta, f.nombre, f.lote, f.categoria].filter(Boolean).join(' '));
        if (!hay.includes(q)) return;
      }
      const derived = deriveFemaleReproState(f.id, state.records, state.reproConfig, today);
      const isMarked = Boolean(entries[f.id]);
      if (onlyPendientes && !isMarked && !derived.pendienteDiagnostico && !derived.tieneDudosaPendiente) {
        return;
      }
      list.push({ animal: f, derived });
    });
    return list;
  }

  function buildBulkServiceBoxHTML(animalId, calc) {
    if (!calc || !calc.compatible || !calc.compatible.service) {
      return '<p class="form-hint" style="margin:0;">Sin servicio previo compatible; ingresa edad fetal o FPP si corresponde.</p>';
    }
    const srv = calc.compatible;
    const srvAgeHint = (srv.dias_desde_servicio !== null && srv.dias_desde_servicio >= 1 && srv.dias_desde_servicio <= 320)
      ? srv.dias_desde_servicio
      : null;
    const deltaTxt = srv.delta_dias !== null ? ` (dif. ${srv.delta_dias} d)` : '';
    return `
      <div class="repro-service-match">
        <label class="repro-service-match__check">
          <input type="checkbox" data-bulk-use-service="1" data-animal-id="${esc(animalId)}"${calc.linked ? ' checked' : ''}>
          <span>Vincular: <strong>${esc(srv.label)}</strong>${esc(deltaTxt)}</span>
        </label>
        ${(calc.ageResult.empty && srvAgeHint !== null) ? `
          <button type="button" class="btn-link" data-bulk-use-service-age="${srvAgeHint}" data-animal-id="${esc(animalId)}" style="margin-top:3px;">
            Usar edad del servicio (${srvAgeHint} d)
          </button>
        ` : ''}
      </div>
    `;
  }

  function buildBulkPreviewHTML(animalId, calc, isManual) {
    if (!calc || !calc.fpp) {
      return '<span class="form-hint">Ingresa edad fetal o vincula un servicio para estimar FPP (±7 d).</span>';
    }
    const concTxt = calc.fechaConcepcion ? `Concepción est.: ${formatDateShort(calc.fechaConcepcion)} · ` : '';
    return `
      <div class="repro-fpp-preview-inner">
        <div><strong>FPP${isManual ? ' (editada)' : ` (${calc.diasGestacionRaza} d)`}:</strong> ${esc(formatDateDisplay(calc.fpp))}</div>
        <div class="repro-fpp-preview-sub">${esc(concTxt)}Ventana ±7 d: <strong>${esc(formatDateShort(calc.fppMin))} – ${esc(formatDateShort(calc.fppMax))}</strong></div>
        ${isManual && calc.fppAuto ? `<button type="button" class="btn-link" data-bulk-recalc-fpp="${esc(animalId)}">Recalcular (${esc(formatDateShort(calc.fppAuto))})</button>` : ''}
      </div>
    `;
  }

  function buildBulkDetailInnerHTML(animalId, entry, diagFecha) {
    if (!entry) return '';
    if (entry.resultado === 'dudosa') {
      return `
        <div class="repro-bulk-detail__inner">
          <p class="form-hint" style="margin:0 0 6px;">Se guardará como <strong>Dudosa</strong> (pendiente de re-chequeo, sin cerrar el servicio previo).</p>
          <input type="text" class="form-input form-input--compact" maxlength="200" placeholder="Nota opcional…" data-bulk-notas="1" data-animal-id="${esc(animalId)}" value="${esc(entry.notas || '')}">
        </div>
      `;
    }
    if (entry.resultado === 'vacia') {
      return `
        <div class="repro-bulk-detail__inner">
          <p class="form-hint" style="margin:0 0 6px;">Se guardará como <strong>Vacía</strong> y cerrará cualquier preñez previa vigente.</p>
          <input type="text" class="form-input form-input--compact" maxlength="200" placeholder="Nota opcional…" data-bulk-notas="1" data-animal-id="${esc(animalId)}" value="${esc(entry.notas || '')}">
        </div>
      `;
    }

    const calc = computeDiagCalc(
      animalId,
      diagFecha,
      entry.edad_valor,
      entry.edad_unidad,
      entry.dias_gestacion_raza,
      entry.use_linked_service,
      entry.fpp,
      entry.fpp_manual,
      state.records,
      state.reproConfig
    );
    const presets = getGestacionPresets();
    const fppVal = entry.fpp_manual ? entry.fpp : (calc.fppAuto || '');
    const isMeses = entry.edad_unidad === 'meses';

    return `
      <div class="repro-bulk-detail__inner">
        <div data-bulk-service-box="${esc(animalId)}" class="repro-diag-service-box">
          ${buildBulkServiceBoxHTML(animalId, calc)}
        </div>

        <div class="repro-bulk-age-row">
          <div class="repro-unit-toggle" role="group" aria-label="Unidad de edad fetal">
            <button type="button" class="repro-unit-btn${!isMeses ? ' is-active' : ''}" data-bulk-age-unit="dias" data-animal-id="${esc(animalId)}" aria-pressed="${!isMeses ? 'true' : 'false'}">Días</button>
            <button type="button" class="repro-unit-btn${isMeses ? ' is-active' : ''}" data-bulk-age-unit="meses" data-animal-id="${esc(animalId)}" aria-pressed="${isMeses ? 'true' : 'false'}">Meses</button>
          </div>
          <input
            type="number"
            class="form-input form-input--compact"
            inputmode="${isMeses ? 'decimal' : 'numeric'}"
            step="${isMeses ? '0.5' : '1'}"
            min="${isMeses ? '0.1' : '1'}"
            max="${isMeses ? '10.6' : '320'}"
            placeholder="${isMeses ? 'Meses (ej. 2.5)' : 'Días (ej. 45)'}"
            data-bulk-age-val="1"
            data-animal-id="${esc(animalId)}"
            value="${esc(entry.edad_valor || '')}"
          >
        </div>
        <p data-bulk-age-hint="${esc(animalId)}" class="form-hint${!calc.ageResult.valid ? ' is-error' : ''}" style="margin:3px 0 6px;">${esc(buildDiagAgeHintText(calc, entry.edad_unidad))}</p>

        <div class="repro-preset-row repro-preset-row--compact" role="group" aria-label="Días de gestación">
          ${presets.map((p) => {
            const active = Number(entry.dias_gestacion_raza) === p.days && !entry.fpp_manual;
            return `<button type="button" class="repro-preset-btn${active ? ' is-active' : ''}" data-bulk-gest-preset="${p.days}" data-animal-id="${esc(animalId)}" aria-pressed="${active ? 'true' : 'false'}"><strong>${esc(p.label)}</strong></button>`;
          }).join('')}
        </div>

        <div class="repro-bulk-fpp-row">
          <label class="form-label" style="margin:0;font-size:0.78rem;">FPP:</label>
          <input type="date" class="form-input form-input--compact" data-bulk-fpp="1" data-animal-id="${esc(animalId)}" value="${esc(fppVal)}">
        </div>
        <div data-bulk-preview="${esc(animalId)}" class="repro-fpp-preview" style="margin-top:6px;">
          ${buildBulkPreviewHTML(animalId, calc, entry.fpp_manual)}
        </div>
        <input type="text" class="form-input form-input--compact" maxlength="200" style="margin-top:6px;" placeholder="Nota opcional…" data-bulk-notas="1" data-animal-id="${esc(animalId)}" value="${esc(entry.notas || '')}">
      </div>
    `;
  }

  function buildBulkRowHTML(animal, derived) {
    const d = state.formDraft || {};
    const entry = d.entries && d.entries[animal.id] ? d.entries[animal.id] : null;
    const activeRes = entry ? entry.resultado : '';
    const lastSrv = findCompatibleServiceForDiag(animal.id, d.fecha || getTodayLocalISO(), null, state.records);
    const srvLine = lastSrv && lastSrv.service
      ? `Últ. servicio: ${lastSrv.label}`
      : 'Sin servicio previo abierto';
    const stateCls = `repro-state--${derived.estado}`;

    return `
      <div class="repro-bulk-row${activeRes ? ` is-marked is-marked--${activeRes}` : ''}" data-bulk-female-row="${esc(animal.id)}">
        <div class="repro-bulk-row__head">
          <div class="repro-bulk-row__info">
            <div class="repro-bulk-row__title">
              <strong>#${esc(animal.chapeta)}</strong>${animal.nombre ? ` <span>${esc(animal.nombre)}</span>` : ''}
              ${animal.lote ? `<span class="repro-pill repro-pill--muted">${esc(animal.lote)}</span>` : ''}
            </div>
            <div class="repro-bulk-row__meta">
              <span class="repro-state-badge repro-state-badge--xs ${esc(stateCls)}">${esc(derived.estadoLabel)}</span>
              ${derived.tieneDudosaPendiente ? '<span class="repro-pill repro-pill--warn">Dudosa</span>' : ''}
              <span>${esc(srvLine)}</span>
            </div>
          </div>
        </div>
        <div class="repro-bulk-btns" role="group" aria-label="Marcar ${esc(formatAnimalLabel(animal))}">
          <button type="button" class="repro-bulk-btn repro-bulk-btn--prenada${activeRes === 'prenada' ? ' is-active' : ''}" data-bulk-mark="prenada" data-animal-id="${esc(animal.id)}" aria-pressed="${activeRes === 'prenada' ? 'true' : 'false'}">Preñada</button>
          <button type="button" class="repro-bulk-btn repro-bulk-btn--vacia${activeRes === 'vacia' ? ' is-active' : ''}" data-bulk-mark="vacia" data-animal-id="${esc(animal.id)}" aria-pressed="${activeRes === 'vacia' ? 'true' : 'false'}">Vacía</button>
          <button type="button" class="repro-bulk-btn repro-bulk-btn--dudosa${activeRes === 'dudosa' ? ' is-active' : ''}" data-bulk-mark="dudosa" data-animal-id="${esc(animal.id)}" aria-pressed="${activeRes === 'dudosa' ? 'true' : 'false'}">Dudosa</button>
        </div>
        <div class="repro-bulk-detail" data-bulk-detail="${esc(animal.id)}"${activeRes ? '' : ' hidden'}>
          ${activeRes ? buildBulkDetailInnerHTML(animal.id, entry, d.fecha || getTodayLocalISO()) : ''}
        </div>
      </div>
    `;
  }

  function renderBulkPalpListHTML() {
    const items = getBulkPalpFemales();
    if (items.length === 0) {
      const onlyPend = !state.formDraft || state.formDraft.scope !== 'todas';
      return `
        <div class="empty-state-inline" style="padding:16px 10px;">
          <p class="form-hint" style="margin:0 0 8px;">${onlyPend ? 'No hay hembras pendientes de palpación con los filtros actuales.' : 'No hay hembras activas que coincidan con los filtros.'}</p>
          ${onlyPend ? '<button type="button" class="btn btn--secondary btn--sm" data-bulk-scope="todas">Ver todas las hembras activas</button>' : ''}
        </div>
      `;
    }
    return items.map(({ animal, derived }) => buildBulkRowHTML(animal, derived)).join('');
  }

  function refreshBulkPalpListOnly(mainRoot) {
    const listEl = mainRoot ? mainRoot.querySelector('#repro-bulk-list') : document.getElementById('repro-bulk-list');
    if (listEl) listEl.innerHTML = renderBulkPalpListHTML();
  }

  function updateBulkRowInPlace(mainRoot, animalId) {
    if (!mainRoot || !state.formDraft) return;
    const rowEl = mainRoot.querySelector(`[data-bulk-female-row="${animalId}"]`);
    if (!rowEl) return;
    const entry = state.formDraft.entries && state.formDraft.entries[animalId] ? state.formDraft.entries[animalId] : null;
    const activeRes = entry ? entry.resultado : '';

    rowEl.classList.remove('is-marked', 'is-marked--prenada', 'is-marked--vacia', 'is-marked--dudosa');
    if (activeRes) {
      rowEl.classList.add('is-marked', `is-marked--${activeRes}`);
    }
    rowEl.querySelectorAll('[data-bulk-mark]').forEach((btn) => {
      const isMatch = btn.getAttribute('data-bulk-mark') === activeRes;
      btn.classList.toggle('is-active', isMatch);
      btn.setAttribute('aria-pressed', isMatch ? 'true' : 'false');
    });

    const detailEl = rowEl.querySelector(`[data-bulk-detail="${animalId}"]`);
    if (detailEl) {
      if (activeRes) {
        detailEl.hidden = false;
        detailEl.innerHTML = buildBulkDetailInnerHTML(animalId, entry, state.formDraft.fecha || getTodayLocalISO());
      } else {
        detailEl.hidden = true;
        detailEl.innerHTML = '';
      }
    }
  }

  function updateBulkRowDetailFull(rowEl, animalId) {
    if (!rowEl || !state.formDraft) return;
    const entry = state.formDraft.entries && state.formDraft.entries[animalId] ? state.formDraft.entries[animalId] : null;
    const detailEl = rowEl.querySelector(`[data-bulk-detail="${animalId}"]`);
    if (detailEl && entry) {
      detailEl.innerHTML = buildBulkDetailInnerHTML(animalId, entry, state.formDraft.fecha || getTodayLocalISO());
    }
  }

  function updateBulkRowPreviewInPlace(rowEl, animalId) {
    if (!rowEl || !state.formDraft || !state.formDraft.entries) return;
    const entry = state.formDraft.entries[animalId];
    if (!entry || entry.resultado !== 'prenada') return;
    const calc = computeDiagCalc(
      animalId,
      state.formDraft.fecha || getTodayLocalISO(),
      entry.edad_valor,
      entry.edad_unidad,
      entry.dias_gestacion_raza,
      entry.use_linked_service,
      entry.fpp,
      entry.fpp_manual,
      state.records,
      state.reproConfig
    );
    const srvBox = rowEl.querySelector(`[data-bulk-service-box="${animalId}"]`);
    if (srvBox) srvBox.innerHTML = buildBulkServiceBoxHTML(animalId, calc);
    const hintEl = rowEl.querySelector(`[data-bulk-age-hint="${animalId}"]`);
    if (hintEl) {
      hintEl.textContent = buildDiagAgeHintText(calc, entry.edad_unidad);
      hintEl.classList.toggle('is-error', !calc.ageResult.valid);
    }
    const fppInput = rowEl.querySelector('[data-bulk-fpp]');
    if (fppInput && !entry.fpp_manual && document.activeElement !== fppInput) {
      fppInput.value = calc.fppAuto || '';
    }
    rowEl.querySelectorAll('[data-bulk-gest-preset]').forEach((b) => {
      const active = Number(b.getAttribute('data-bulk-gest-preset')) === Number(entry.dias_gestacion_raza) && !entry.fpp_manual;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    const prevEl = rowEl.querySelector(`[data-bulk-preview="${animalId}"]`);
    if (prevEl) prevEl.innerHTML = buildBulkPreviewHTML(animalId, calc, entry.fpp_manual);
  }

  function updateBulkFooterSummary(mainRoot) {
    if (!mainRoot || !state.formDraft) return;
    const counts = countBulkEntries(state.formDraft.entries);
    const sumEl = mainRoot.querySelector('#repro-bulk-summary');
    if (sumEl) {
      sumEl.textContent = counts.total === 0
        ? 'Sin hembras marcadas aún'
        : `Preñadas: ${counts.prenada} · Vacías: ${counts.vacia} · Dudosas: ${counts.dudosa}`;
    }
    const saveBtn = mainRoot.querySelector('#btn-save-bulk-palp');
    if (saveBtn) {
      saveBtn.disabled = state.isSaving || counts.total === 0;
      saveBtn.textContent = state.isSaving ? 'Guardando…' : `Guardar jornada (${counts.total})`;
    }
  }

  /* ========================================================================
     Renderizado de Formularios
     ======================================================================== */

  function renderActivePanelHTML() {
    if (!state.activePanel) return '';
    if (state.activePanel === 'iatf-form') {
      return IATF.renderCreatePanelHTML();
    }
    if (state.activePanel === 'iatf-exec') {
      return IATF.renderExecPanelHTML();
    }
    if (!state.formDraft) return '';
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
      const calc = computeDiagCalc(
        d.animal_id,
        d.fecha,
        d.edad_valor,
        d.edad_unidad,
        d.dias_gestacion_raza,
        d.use_linked_service,
        d.fpp,
        d.fpp_manual,
        state.records,
        state.reproConfig
      );
      const isPrenada = d.resultado === 'prenada';
      const isDudosa = d.resultado === 'dudosa';
      const isVacia = d.resultado === 'vacia';
      const presets = GESTACION_PRESETS.slice();
      const cfgDef = state.reproConfig.dias_gestacion_default;
      if (!presets.some((p) => p.days === cfgDef)) {
        presets.unshift({ days: cfgDef, label: `${cfgDef} d`, sub: 'Predeterminado' });
      }
      const fppInputVal = d.fpp_manual ? d.fpp : (calc.fppAuto || '');
      const noteText = isDudosa
        ? 'No marca a la hembra como Preñada ni cierra el servicio previo; queda pendiente de re-chequeo.'
        : isVacia
          ? 'Cierra cualquier preñez previa vigente.'
          : '';
      return `
        <form id="form-repro-diag" class="field-card field-card--highlight repro-form-card" novalidate>
          ${renderQuickReturnBannerHTML()}
          <h3 class="inline-panel__title">Registrar diagnóstico</h3>
          <p class="form-hint">Puede registrar preñez, vacía o dudosa aunque no haya servicio previo en la app.</p>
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
            <div class="segmented-group segmented-group--3" role="radiogroup" aria-label="Resultado">
              <label class="segmented-radio">
                <input type="radio" name="repro_diag_resultado" value="prenada"${isPrenada ? ' checked' : ''}>
                <span>Preñada</span>
              </label>
              <label class="segmented-radio">
                <input type="radio" name="repro_diag_resultado" value="vacia"${isVacia ? ' checked' : ''}>
                <span>Vacía</span>
              </label>
              <label class="segmented-radio">
                <input type="radio" name="repro_diag_resultado" value="dudosa"${isDudosa ? ' checked' : ''}>
                <span>Dudosa</span>
              </label>
            </div>
            <p id="repro-diag-res-note" class="form-hint" style="margin-top:6px;"${isPrenada ? ' hidden' : ''}>${esc(noteText)}</p>
          </div>

          <div id="repro-diag-prenada-wrap" class="repro-diag-prenada-box"${!isPrenada ? ' hidden' : ''}>
            <div id="repro-diag-service-box" class="repro-diag-service-box">
              ${buildDiagServiceBoxHTML(calc)}
            </div>

            <div class="form-field" style="margin-top:10px;">
              <div class="repro-age-head">
                <label class="form-label" for="repro-diag-edad-valor" style="margin:0;">Edad fetal estimada (opcional)</label>
                <div class="repro-unit-toggle" role="group" aria-label="Unidad de edad fetal">
                  <button type="button" class="repro-unit-btn${d.edad_unidad !== 'meses' ? ' is-active' : ''}" data-diag-age-unit="dias" aria-pressed="${d.edad_unidad !== 'meses' ? 'true' : 'false'}">Días</button>
                  <button type="button" class="repro-unit-btn${d.edad_unidad === 'meses' ? ' is-active' : ''}" data-diag-age-unit="meses" aria-pressed="${d.edad_unidad === 'meses' ? 'true' : 'false'}">Meses</button>
                </div>
              </div>
              <input
                type="number"
                id="repro-diag-edad-valor"
                class="form-input"
                inputmode="${d.edad_unidad === 'meses' ? 'decimal' : 'numeric'}"
                step="${d.edad_unidad === 'meses' ? '0.5' : '1'}"
                min="${d.edad_unidad === 'meses' ? '0.1' : '1'}"
                max="${d.edad_unidad === 'meses' ? '10.6' : '320'}"
                placeholder="${d.edad_unidad === 'meses' ? 'Ej. 2.5' : 'Ej. 45'}"
                value="${esc(d.edad_valor)}"
              >
              <p id="repro-diag-age-hint" class="form-hint${!calc.ageResult.valid ? ' is-error' : ''}" style="margin:4px 0 0;">${esc(buildDiagAgeHintText(calc, d.edad_unidad))}</p>
            </div>

            <div class="form-field" style="margin-top:10px;">
              <span class="form-label">Días de gestación según cruce / raza</span>
              <div class="repro-preset-row" role="group" aria-label="Días de gestación">
                ${presets.map((p) => {
                  const active = Number(d.dias_gestacion_raza) === p.days && !d.fpp_manual;
                  return `<button type="button" class="repro-preset-btn${active ? ' is-active' : ''}" data-diag-gest-preset="${p.days}" aria-pressed="${active ? 'true' : 'false'}"><strong>${esc(p.label)}</strong><span>${esc(p.sub)}</span></button>`;
                }).join('')}
              </div>
            </div>

            <div class="form-field" style="margin-top:10px;">
              <label class="form-label" for="repro-diag-fpp">Fecha probable de parto (FPP, editable)</label>
              <input type="date" id="repro-diag-fpp" class="form-input" value="${esc(fppInputVal)}">
              <div id="repro-diag-fpp-summary" class="repro-fpp-preview">${buildDiagFppSummaryHTML(calc, d.fpp_manual)}</div>
            </div>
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

    if (state.activePanel === 'palp-masiva') {
      const lotes = state.lotesList.slice();
      const entries = d.entries && typeof d.entries === 'object' ? d.entries : {};
      const counts = countBulkEntries(entries);
      const totalMarked = counts.total;
      return `
        <form id="form-repro-bulk-palp" class="field-card field-card--highlight repro-form-card repro-bulk-panel" novalidate>
          <div class="repro-section-head" style="margin-bottom:8px;">
            <div>
              <h3 class="inline-panel__title" style="margin:0;">Palpación / Ecografía masiva</h3>
              <p class="form-hint" style="margin:2px 0 0;">Marque rápidamente cada hembra en manga y guarde la jornada completa.</p>
            </div>
            <button type="button" class="btn btn--secondary btn--sm" data-action="repro-cancel-panel">Cerrar</button>
          </div>
          ${errorHTML}

          <div class="repro-bulk-head">
            <div class="form-grid form-grid--two">
              <div class="form-field">
                <label class="form-label" for="repro-bulk-fecha">Fecha jornada *</label>
                <input type="date" id="repro-bulk-fecha" class="form-input" max="${esc(today)}" value="${esc(d.fecha)}" required>
              </div>
              <div class="form-field">
                <span class="form-label">Método *</span>
                <div class="segmented-group segmented-group--2" role="radiogroup" aria-label="Método">
                  <label class="segmented-radio">
                    <input type="radio" name="repro_bulk_metodo" value="palpacion"${d.metodo !== 'eco' ? ' checked' : ''}>
                    <span>Palpación</span>
                  </label>
                  <label class="segmented-radio">
                    <input type="radio" name="repro_bulk_metodo" value="eco"${d.metodo === 'eco' ? ' checked' : ''}>
                    <span>Eco</span>
                  </label>
                </div>
              </div>
            </div>

            <div class="form-grid form-grid--two" style="margin-top:8px;">
              <div class="form-field">
                <label class="form-label" for="repro-bulk-lote">Filtrar por lote</label>
                <select id="repro-bulk-lote" class="form-input form-select">
                  <option value="Todos"${d.lote === 'Todos' ? ' selected' : ''}>Todos los lotes</option>
                  ${lotes.map((l) => `<option value="${esc(l)}"${d.lote === l ? ' selected' : ''}>${esc(l)}</option>`).join('')}
                  <option value="${SIN_LOTE_TOKEN}"${d.lote === SIN_LOTE_TOKEN ? ' selected' : ''}>Sin lote asignado</option>
                </select>
              </div>
              <div class="form-field">
                <label class="form-label" for="repro-bulk-search">Buscar chapeta / nombre</label>
                <input type="search" id="repro-bulk-search" class="form-input" placeholder="Buscar…" autocomplete="off" value="${esc(d.search || '')}">
              </div>
            </div>

            <div class="repro-scope-row" role="group" aria-label="Hembras a mostrar">
              <button type="button" class="repro-unit-btn${d.scope !== 'todas' ? ' is-active' : ''}" data-bulk-scope="pendientes" aria-pressed="${d.scope !== 'todas' ? 'true' : 'false'}">Pendientes de palpación</button>
              <button type="button" class="repro-unit-btn${d.scope === 'todas' ? ' is-active' : ''}" data-bulk-scope="todas" aria-pressed="${d.scope === 'todas' ? 'true' : 'false'}">Todas las hembras activas</button>
            </div>
          </div>

          <div id="repro-bulk-list" class="repro-bulk-list">
            ${renderBulkPalpListHTML()}
          </div>

          <div class="repro-bulk-footer">
            <div id="repro-bulk-summary" class="repro-bulk-summary">
              ${totalMarked === 0
                ? 'Sin hembras marcadas aún'
                : `Preñadas: ${counts.prenada} · Vacías: ${counts.vacia} · Dudosas: ${counts.dudosa}`}
            </div>
            <div class="btn-row" style="margin-top:8px;">
              <button type="submit" id="btn-save-bulk-palp" class="btn btn--primary btn--full"${state.isSaving || totalMarked === 0 ? ' disabled' : ''}>
                ${state.isSaving ? 'Guardando…' : `Guardar jornada (${totalMarked})`}
              </button>
            </div>
          </div>
        </form>
      `;
    }

    if (state.activePanel === 'parto-aborto-form') {
      const isAborto = d.evento_tipo === TIPOS.ABORTO;
      const resultado = (d.resultado === 'muerta' || d.resultado === 'mellizos') ? d.resultado : 'viva';
      const tipoParto = (d.tipo_parto === 'asistido' || d.tipo_parto === 'distocia') ? d.tipo_parto : 'normal';
      const sexo1 = d.cria_sexo_1 === 'Macho' ? 'Macho' : 'Hembra';
      const sexo2 = d.cria_sexo_2 === 'Macho' ? 'Macho' : 'Hembra';
      return `
        <form id="form-repro-pa" class="field-card field-card--highlight repro-form-card" novalidate>
          ${renderQuickReturnBannerHTML()}
          <h3 class="inline-panel__title">${isAborto ? 'Registrar aborto' : 'Registrar parto'}</h3>
          <p class="form-hint">${isAborto ? 'Cierra la preñez activa de la hembra.' : 'Cierra la preñez activa y permite crear la ficha de la cría al guardar.'}</p>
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

          ${!isAborto ? `
            <div class="form-field" style="margin-top:10px;">
              <span class="form-label">Resultado del parto *</span>
              <div class="segmented-group segmented-group--3" role="group" aria-label="Resultado del parto">
                <button type="button" class="segmented-btn${resultado === 'viva' ? ' is-active' : ''}" data-parto-resultado="viva" aria-pressed="${resultado === 'viva' ? 'true' : 'false'}">Cría viva</button>
                <button type="button" class="segmented-btn${resultado === 'muerta' ? ' is-active' : ''}" data-parto-resultado="muerta" aria-pressed="${resultado === 'muerta' ? 'true' : 'false'}">Cría muerta</button>
                <button type="button" class="segmented-btn${resultado === 'mellizos' ? ' is-active' : ''}" data-parto-resultado="mellizos" aria-pressed="${resultado === 'mellizos' ? 'true' : 'false'}">Mellizos</button>
              </div>
            </div>

            <div class="form-field" style="margin-top:10px;">
              <span class="form-label">Tipo de parto *</span>
              <div class="segmented-group segmented-group--3" role="group" aria-label="Tipo de parto">
                <button type="button" class="segmented-btn${tipoParto === 'normal' ? ' is-active' : ''}" data-parto-tipo="normal" aria-pressed="${tipoParto === 'normal' ? 'true' : 'false'}">Normal</button>
                <button type="button" class="segmented-btn${tipoParto === 'asistido' ? ' is-active' : ''}" data-parto-tipo="asistido" aria-pressed="${tipoParto === 'asistido' ? 'true' : 'false'}">Asistido</button>
                <button type="button" class="segmented-btn${tipoParto === 'distocia' ? ' is-active' : ''}" data-parto-tipo="distocia" aria-pressed="${tipoParto === 'distocia' ? 'true' : 'false'}">Distocia</button>
              </div>
            </div>

            <div class="form-grid form-grid--two" style="margin-top:10px;">
              <div class="form-field">
                <span class="form-label">${resultado === 'mellizos' ? 'Sexo cría 1 *' : 'Sexo de la cría *'}</span>
                <div class="segmented-group segmented-group--2" role="group" aria-label="Sexo cría 1">
                  <button type="button" class="segmented-btn${sexo1 === 'Hembra' ? ' is-active' : ''}" data-cria-sexo-idx="1" data-cria-sexo-val="Hembra" aria-pressed="${sexo1 === 'Hembra' ? 'true' : 'false'}">Hembra</button>
                  <button type="button" class="segmented-btn${sexo1 === 'Macho' ? ' is-active' : ''}" data-cria-sexo-idx="1" data-cria-sexo-val="Macho" aria-pressed="${sexo1 === 'Macho' ? 'true' : 'false'}">Macho</button>
                </div>
              </div>
              ${resultado === 'mellizos' ? `
                <div class="form-field">
                  <span class="form-label">Sexo cría 2 *</span>
                  <div class="segmented-group segmented-group--2" role="group" aria-label="Sexo cría 2">
                    <button type="button" class="segmented-btn${sexo2 === 'Hembra' ? ' is-active' : ''}" data-cria-sexo-idx="2" data-cria-sexo-val="Hembra" aria-pressed="${sexo2 === 'Hembra' ? 'true' : 'false'}">Hembra</button>
                    <button type="button" class="segmented-btn${sexo2 === 'Macho' ? ' is-active' : ''}" data-cria-sexo-idx="2" data-cria-sexo-val="Macho" aria-pressed="${sexo2 === 'Macho' ? 'true' : 'false'}">Macho</button>
                  </div>
                </div>
              ` : ''}
            </div>

            <div id="repro-pa-paternity-preview" style="margin-top:10px;">
              ${buildPartoPaternityPreviewHTML(d.animal_id, d.fecha)}
            </div>
          ` : ''}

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

  function renderReproKPIsSectionHTML() {
    const kpis = ANALYTICS.computeReproKPIs({
      animals: state.animals,
      reproRecords: state.records,
      reproConfig: state.reproConfig,
      periodo: state.kpiPeriod,
      lote: state.kpiLote,
      todayISO: getTodayLocalISO(),
      deriveFemaleReproState
    });
    const realLotes = [];
    const seenLotes = new Set();
    const addRealLote = (raw) => {
      const clean = String(raw || '').trim();
      if (!clean || clean === 'Todos' || clean === SIN_LOTE_TOKEN) return;
      const norm = normalizeSearchText(clean);
      if (seenLotes.has(norm)) return;
      seenLotes.add(norm);
      realLotes.push(clean);
    };
    (Array.isArray(state.lotesList) ? state.lotesList : []).forEach(addRealLote);
    addRealLote(state.kpiLote);
    const periodChips = [
      { id: '90d', label: 'Últimos 90 días' },
      { id: '365d', label: 'Último año' },
      { id: 'all', label: 'Todo' }
    ];
    const quickRate = kpis.tasaPrenezIA.tasa.displayText;

    if (!state.kpisOpen) {
      return `
        <section id="repro-kpis-section" class="field-card repro-kpis-card">
          <button
            type="button"
            class="repro-kpis-toggle"
            data-kpi-toggle="1"
            aria-expanded="false"
            aria-controls="repro-kpis-body"
          >
            <div class="repro-kpis-toggle__left">
              <h3 class="field-card__title" style="margin:0;">Indicadores reproductivos</h3>
              <p class="form-hint" style="margin:2px 0 0;">
                ${kpis.fotoActual.total} vientres · Preñez IA: ${esc(quickRate)} · S/C: ${esc(kpis.serviciosPorConcepcion.avgText)}
              </p>
            </div>
            <span class="repro-pill repro-pill--info">Ver KPIs ▼</span>
          </button>
        </section>
      `;
    }

    const foto = kpis.fotoActual;
    const ia = kpis.tasaPrenezIA;
    const sc = kpis.serviciosPorConcepcion;
    const pa = kpis.partosYAbortos;
    const partosBreakdown = [`Vivas: ${pa.viva}`, `Muertas: ${pa.muerta}`, `Mellizos: ${pa.mellizos}`];
    if (pa.sinDetalle > 0) partosBreakdown.push(`Sin detalle: ${pa.sinDetalle}`);

    return `
      <section id="repro-kpis-section" class="field-card repro-kpis-card">
        <button
          type="button"
          class="repro-kpis-toggle"
          data-kpi-toggle="1"
          aria-expanded="true"
          aria-controls="repro-kpis-body"
        >
          <div class="repro-kpis-toggle__left">
            <h3 class="field-card__title" style="margin:0;">Indicadores reproductivos</h3>
            <p class="form-hint" style="margin:2px 0 0;">Hembras activas en categorías reproductivas (Vaca y Novilla).</p>
          </div>
          <span class="repro-pill repro-pill--muted">Ocultar ▲</span>
        </button>

        <div id="repro-kpis-body" class="repro-kpis-body">
          <div class="termo-canastilla-bar" role="group" aria-label="Periodo de indicadores">
            ${periodChips.map((c) => `
              <button
                type="button"
                class="termo-canastilla-pill${state.kpiPeriod === c.id ? ' is-active' : ''}"
                data-kpi-period="${esc(c.id)}"
                aria-pressed="${state.kpiPeriod === c.id ? 'true' : 'false'}"
              >
                ${esc(c.label)}
              </button>
            `).join('')}
          </div>

          <div class="form-field" style="margin-top:8px;">
            <label class="form-label" for="repro-kpi-lote">Filtrar por lote</label>
            <select id="repro-kpi-lote" class="form-input form-input--compact form-select">
              <option value="Todos"${state.kpiLote === 'Todos' ? ' selected' : ''}>Todos los lotes</option>
              ${realLotes.map((l) => `<option value="${esc(l)}"${state.kpiLote === l ? ' selected' : ''}>${esc(l)}</option>`).join('')}
              <option value="${SIN_LOTE_TOKEN}"${state.kpiLote === SIN_LOTE_TOKEN ? ' selected' : ''}>Sin lote asignado</option>
            </select>
          </div>

          <!-- 1. Foto actual de hembras reproductivas activas -->
          <div class="repro-kpi-block">
            <h4 class="repro-kpi-subtitle">Foto actual de vientres activos (${foto.total})</h4>
            <div class="repro-kpi-cards">
              <div class="repro-kpi-tile repro-kpi-tile--ok">
                <span class="repro-kpi-tile__label">Preñadas</span>
                <strong class="repro-kpi-tile__val">${esc(foto.prenadas.pctText)}</strong>
                <span class="repro-kpi-tile__ratio">${esc(foto.prenadas.ratioText)}</span>
              </div>
              <div class="repro-kpi-tile repro-kpi-tile--info">
                <span class="repro-kpi-tile__label">Servidas / Repaso</span>
                <strong class="repro-kpi-tile__val">${esc(foto.servidasEnRepaso.pctText)}</strong>
                <span class="repro-kpi-tile__ratio">${esc(foto.servidasEnRepaso.ratioText)}</span>
              </div>
              <div class="repro-kpi-tile">
                <span class="repro-kpi-tile__label">Vacías</span>
                <strong class="repro-kpi-tile__val">${esc(foto.vacias.pctText)}</strong>
                <span class="repro-kpi-tile__ratio">${esc(foto.vacias.ratioText)}</span>
              </div>
              <div class="repro-kpi-tile repro-kpi-tile--warn">
                <span class="repro-kpi-tile__label">Dudosas (no preñ.)</span>
                <strong class="repro-kpi-tile__val">${esc(foto.dudosas.pctText)}</strong>
                <span class="repro-kpi-tile__ratio">${esc(foto.dudosas.ratioText)}</span>
              </div>
            </div>
          </div>

          <!-- 2, 5 y 6. Tasa de preñez IA, S/C, Partos y Abortos -->
          <div class="repro-kpi-block">
            <h4 class="repro-kpi-subtitle">Resultados del periodo</h4>
            <div class="repro-kpi-cards repro-kpi-cards--3">
              <div class="repro-kpi-tile repro-kpi-tile--ok">
                <span class="repro-kpi-tile__label">Preñez por IA</span>
                <strong class="repro-kpi-tile__val">${esc(ia.tasa.pctText)}</strong>
                <span class="repro-kpi-tile__ratio">${esc(ia.tasa.ratioText)} eval. · ${ia.pendientes} pend.</span>
              </div>
              <div class="repro-kpi-tile repro-kpi-tile--info">
                <span class="repro-kpi-tile__label">Servicios / concepción</span>
                <strong class="repro-kpi-tile__val">${esc(sc.avgText)}</strong>
                <span class="repro-kpi-tile__ratio">${esc(sc.ratioText)}</span>
              </div>
              <div class="repro-kpi-tile">
                <span class="repro-kpi-tile__label">Partos / Abortos</span>
                <strong class="repro-kpi-tile__val">${pa.totalPartos} / ${pa.totalAbortos}</strong>
                <span class="repro-kpi-tile__ratio">${esc(partosBreakdown.join(' · '))}</span>
              </div>
            </div>
          </div>

          <!-- 3. Rendimiento por protocolo IATF -->
          <div class="repro-kpi-block">
            <h4 class="repro-kpi-subtitle">Rendimiento por protocolo IATF</h4>
            ${kpis.porProtocoloIATF.length > 0 ? `
              <div class="repro-kpi-table-wrap">
                <table class="repro-kpi-table">
                  <thead>
                    <tr>
                      <th>Protocolo</th>
                      <th class="num">Insem.</th>
                      <th class="num">Eval.</th>
                      <th class="num">Preñ.</th>
                      <th class="num">%</th>
                      <th class="num">Pend.</th>
                      <th class="num">Excl.</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${kpis.porProtocoloIATF.map((p) => {
                      const protoLoteLabel = p.lote === SIN_LOTE_TOKEN ? 'Sin lote asignado' : (p.lote && p.lote !== 'Todos' ? p.lote : 'Varios lotes');
                      return `
                      <tr>
                        <td>
                          <strong>${esc(p.nombre)}</strong>
                          <span class="repro-kpi-subcell">${esc(protoLoteLabel)} · ${esc(formatDateShort(p.fecha))}</span>
                        </td>
                        <td class="num">${p.inseminadas}</td>
                        <td class="num">${p.evaluadas}</td>
                        <td class="num">${p.prenadas}</td>
                        <td class="num">${esc(p.tasa.pctText)}</td>
                        <td class="num">${p.pendientes}</td>
                        <td class="num">${p.excluidas}</td>
                      </tr>
                    `;
                    }).join('')}
                  </tbody>
                </table>
              </div>
            ` : '<p class="form-hint" style="margin:4px 0 0;">Sin datos de protocolos IATF con inseminaciones en este periodo.</p>'}
          </div>

          <!-- 4. Rendimiento por toro -->
          <div class="repro-kpi-block">
            <h4 class="repro-kpi-subtitle">Rendimiento por toro</h4>
            ${kpis.porToro.length > 0 ? `
              <div class="repro-kpi-table-wrap">
                <table class="repro-kpi-table">
                  <thead>
                    <tr>
                      <th>Toro</th>
                      <th class="num">IAs</th>
                      <th class="num">Eval.</th>
                      <th class="num">Preñ.</th>
                      <th class="num">%</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${kpis.porToro.map((b) => `
                      <tr class="${b.smallSample ? 'repro-kpi-small-sample' : ''}">
                        <td>
                          <strong>${esc(b.toro)}</strong>
                          ${b.smallSample ? '<span class="repro-pill repro-pill--warn repro-kpi-sample-tag">n&lt;5</span>' : ''}
                        </td>
                        <td class="num">${b.ias}</td>
                        <td class="num">${b.evaluadas}</td>
                        <td class="num">${b.prenadas}</td>
                        <td class="num">${esc(b.tasa.pctText)}${b.tasa.den > 0 ? ` (${esc(b.tasa.ratioText)})` : ''}</td>
                      </tr>
                    `).join('')}
                  </tbody>
                </table>
              </div>
              ${kpis.porToro.some((b) => b.smallSample) ? '<p class="form-hint" style="margin:4px 0 0;">Las filas marcadas con <strong>n&lt;5</strong> tienen muestra pequeña (menos de 5 IAs evaluadas).</p>' : ''}
            ` : '<p class="form-hint" style="margin:4px 0 0;">Sin inseminaciones registradas en este periodo.</p>'}
          </div>
        </div>
      </section>
    `;
  }

  function renderAgendaTabHTML() {
    const reproConfig = getEffectiveReproConfig();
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
          <p class="empty-state__desc">Cuando registre celos, inseminaciones, protocolos IATF, repasos o alertas en el termo, aparecerán aquí para actuar con un toque.</p>
          <div class="btn-row" style="justify-content:center;">
            <button type="button" class="btn btn--primary btn--sm" data-goto-tab="servicios">Ir a Servicios e IA</button>
          </div>
        </div>
      ` : ''}

      ${agenda.iatfItems.length > 0 ? `
        <section id="repro-agenda-iatf-card" class="field-card repro-agenda-card">
          <h3 class="field-card__title">Pasos de protocolos IATF (${agenda.iatfItems.length})</h3>
          <div class="repro-agenda-list">
            ${agenda.iatfItems.map((item) => `
              <button
                type="button"
                class="repro-agenda-item${item.bucket === 'overdue' ? ' repro-agenda-item--danger' : ''}"
                data-agenda-iatf-id="${esc(item.protocoloId)}"
                data-agenda-iatf-step="${item.stepIndex}"
              >
                <div class="repro-agenda-item__body">
                  <strong>D${item.dia}: ${esc(item.protocolo.nombre || 'Protocolo IATF')}</strong>
                  <span>${esc(item.titulo)} · ${item.doneCount}/${item.totalCount} hechas · ${esc(formatDateShort(item.scheduledDate))}</span>
                </div>
                <span class="repro-pill ${item.bucket === 'overdue' ? 'repro-pill--danger' : (item.bucket === 'today' ? 'repro-pill--warn' : 'repro-pill--info')}">
                  ${esc(item.statusLabel)}
                </span>
              </button>
            `).join('')}
          </div>
        </section>
      ` : ''}

      ${agenda.partoItems.length > 0 ? `
        <section id="repro-agenda-partos-card" class="field-card repro-agenda-card">
          <h3 class="field-card__title">Próximos partos (≤ 15 d) (${agenda.partoItems.length})</h3>
          <div class="repro-agenda-list">
            ${agenda.partoItems.map((item) => {
              const isOver = item.bucket === 'overdue';
              const isToday = item.bucket === 'today';
              const pillText = isOver ? `Vencido ${Math.abs(item.diasFaltantes)} d` : (isToday ? 'Hoy' : `En ${item.diasFaltantes} d`);
              const pillCls = isOver ? 'repro-pill--danger' : (isToday || item.diasFaltantes <= 3 ? 'repro-pill--warn' : 'repro-pill--ok');
              return `
                <button
                  type="button"
                  class="repro-agenda-item${isOver ? ' repro-agenda-item--danger' : ''}"
                  data-agenda-parto="${esc(item.animal.id)}"
                >
                  <div class="repro-agenda-item__body">
                    <strong>${esc(formatAnimalLabel(item.animal))}</strong>
                    <span>FPP ${esc(formatDateDisplay(item.fpp))}${item.animal.lote ? ` · ${esc(item.animal.lote)}` : ''}</span>
                  </div>
                  <span class="repro-pill ${pillCls}">${esc(pillText)}</span>
                </button>
              `;
            }).join('')}
          </div>
        </section>
      ` : ''}

      ${agenda.ampmItems.length > 0 ? `
        <section class="field-card repro-agenda-card">
          <h3 class="field-card__title">Ventanas AM/PM (${agenda.ampmItems.length})</h3>
          <div class="repro-agenda-list">
            ${agenda.ampmItems.map((item) => {
              const st = item.ventana.status;
              const pillCls = st === 'vencida' ? 'repro-pill--danger' : (st === 'activa' ? 'repro-pill--warn' : 'repro-pill--info');
              const pillTxt = st === 'vencida' ? 'Vencida' : (st === 'activa' ? 'Hoy' : `${item.ventana.targetFranja} mañana`);
              return `
                <button
                  type="button"
                  class="repro-agenda-item${st === 'vencida' ? ' repro-agenda-item--danger' : ''}"
                  data-agenda-ia="${esc(item.animal.id)}"
                  data-agenda-celo-id="${esc(item.celo.id)}"
                >
                  <div class="repro-agenda-item__body">
                    <strong>${esc(formatAnimalLabel(item.animal))}</strong>
                    <span>Celo ${esc(item.celo.franja || 'AM')} (${esc(formatDateShort(item.celo.fecha))}) → IA ${esc(item.ventana.label)}</span>
                  </div>
                  <span class="repro-pill ${pillCls}">${esc(pillTxt)}</span>
                </button>
              `;
            }).join('')}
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
              const isDud = Boolean(item.tieneDudosaPendiente || (item.ref && item.ref.source === 'dudosa'));
              const badges = [];
              if (isDud) {
                badges.push('Dudosa');
              } else {
                if (item.listaEco) badges.push(`Eco ${reproConfig.dias_diagnostico_eco}d`);
                if (item.listaPalp) badges.push(`Palp ${reproConfig.dias_diagnostico_palp}d`);
              }
              const srcTxt = isDud ? 'Re-chequeo desde' : (item.ref.source === 'repaso' ? 'Repaso del' : 'IA del');
              return `
                <button
                  type="button"
                  class="repro-agenda-item"
                  data-agenda-diag="${esc(item.animal.id)}"
                >
                  <div class="repro-agenda-item__body">
                    <strong>${esc(formatAnimalLabel(item.animal))}</strong>
                    <span>${esc(srcTxt)} ${esc(formatDateShort(item.ref.fecha))} · ${item.ref.days} días · ${esc(badges.join(' / '))}</span>
                  </div>
                  <span class="repro-pill ${isDud ? 'repro-pill--warn' : 'repro-pill--ok'}">${isDud ? 'Re-chequear' : 'Diagnosticar'}</span>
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

      ${renderReproKPIsSectionHTML()}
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
      const linkedProto = rec.protocolo_iatf_id
        ? state.records.find((r) => r && r.tipo === TIPOS.PROTOCOLO_IATF && r.id === rec.protocolo_iatf_id)
        : null;
      const protoTxt = linkedProto ? linkedProto.nombre : '';
      return `
        <article class="field-card repro-event-card">
          <div class="repro-event-card__top">
            <div class="repro-event-card__info">
              <div class="repro-event-card__head">
                <span class="repro-pill repro-pill--info">${rec.protocolo_iatf_id ? 'IATF' : 'IA'}</span>
                ${showAnimal && animalLabel ? `<strong>${esc(animalLabel)}</strong>` : ''}
                <span class="repro-event-card__date">${esc(formatDateDisplay(rec.fecha))}</span>
              </div>
              <p class="repro-event-card__meta"><strong>${esc(bullTxt)}</strong> · ${esc(meta.join(' · '))}</p>
              ${protoTxt ? `<p class="repro-event-card__meta">Protocolo: ${esc(protoTxt)}</p>` : ''}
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
      const normRes = normalizeDiagResult(rec.resultado);
      const isPos = normRes === 'prenada';
      const isDud = normRes === 'dudosa';
      const pillCls = isPos ? 'repro-pill--ok' : (isDud ? 'repro-pill--warn' : 'repro-pill--muted');
      const resLabel = isPos ? 'Preñada' : (isDud ? 'Dudosa' : 'Vacía');
      const metLabel = rec.metodo === 'palpacion' ? 'Palpación' : 'Ecografía';
      const metaParts = [metLabel];
      if (isPos && rec.dias_gestacion) {
        metaParts.push(`${rec.dias_gestacion} d gestación`);
      }
      if (isDud) {
        metaParts.push('Pendiente de re-chequeo');
      }
      const fppValid = isPos && typeof rec.fpp === 'string' && parseLocalDateParts(rec.fpp);
      const fppLine = fppValid
        ? `FPP: ${formatDateDisplay(rec.fpp)} (±7 d: ${formatDateShort(addCalendarDays(rec.fpp, -7))} – ${formatDateShort(addCalendarDays(rec.fpp, 7))})`
        : '';
      return `
        <article class="field-card repro-event-card">
          <div class="repro-event-card__top">
            <div class="repro-event-card__info">
              <div class="repro-event-card__head">
                <span class="repro-pill ${pillCls}">${esc(resLabel)}</span>
                ${showAnimal && animalLabel ? `<strong>${esc(animalLabel)}</strong>` : ''}
                <span class="repro-event-card__date">${esc(formatDateDisplay(rec.fecha))}</span>
              </div>
              <p class="repro-event-card__meta">${esc(metaParts.join(' · '))}</p>
              ${fppLine ? `<p class="repro-event-card__meta">${esc(fppLine)}</p>` : ''}
              ${rec.notas ? `<p class="repro-event-card__note">${esc(rec.notas)}</p>` : ''}
            </div>
            <button type="button" class="btn btn--danger-outline btn--sm repro-del-btn" data-delete-repro="${esc(rec.id)}"${deleteDisabled}>Eliminar</button>
          </div>
        </article>
      `;
    }

    if (rec.tipo === TIPOS.PARTO || rec.tipo === TIPOS.ABORTO) {
      const isAborto = rec.tipo === TIPOS.ABORTO;
      const metaParts = [];
      if (!isAborto) {
        if (rec.resultado && PARTO_RESULTADOS[rec.resultado]) {
          metaParts.push(PARTO_RESULTADOS[rec.resultado]);
        }
        if (rec.tipo_parto && PARTO_TIPOS[rec.tipo_parto]) {
          metaParts.push(PARTO_TIPOS[rec.tipo_parto]);
        }
        if (Array.isArray(rec.crias_sexo) && rec.crias_sexo.length > 0) {
          metaParts.push(rec.crias_sexo.join(' / '));
        }
      }
      const pat = !isAborto && rec.paternidad_resuelta && typeof rec.paternidad_resuelta === 'object'
        ? rec.paternidad_resuelta
        : null;
      const patTxt = (pat && (pat.origen === 'ia' || pat.origen === 'repaso_unico') && pat.padre_texto)
        ? `Padre: ${pat.padre_texto}`
        : '';
      return `
        <article class="field-card repro-event-card">
          <div class="repro-event-card__top">
            <div class="repro-event-card__info">
              <div class="repro-event-card__head">
                <span class="repro-pill ${isAborto ? 'repro-pill--danger' : 'repro-pill--ok'}">${isAborto ? 'Aborto' : 'Parto'}</span>
                ${showAnimal && animalLabel ? `<strong>${esc(animalLabel)}</strong>` : ''}
                <span class="repro-event-card__date">${esc(formatDateDisplay(rec.fecha))}</span>
              </div>
              ${metaParts.length > 0 ? `<p class="repro-event-card__meta">${esc(metaParts.join(' · '))}</p>` : ''}
              ${patTxt ? `<p class="repro-event-card__meta">${esc(patTxt)}</p>` : ''}
              ${rec.notas ? `<p class="repro-event-card__note">${esc(rec.notas)}</p>` : ''}
              ${!isAborto ? renderPartoCalfButtonsHTML(rec) : ''}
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
          <p class="form-hint">Celos (regla AM/PM), inseminaciones, protocolos IATF y repasos con toro.</p>
        </div>
        <button type="button" class="btn btn--secondary btn--sm" data-open-panel="config-form">Ajustes</button>
      </div>

      <div class="repro-action-bar repro-action-bar--4">
        <button type="button" class="btn btn--primary btn--sm" data-open-panel="celo-form">+ Celo</button>
        <button type="button" class="btn btn--primary btn--sm" data-open-panel="ia-form">+ IA</button>
        <button type="button" class="btn btn--earth btn--sm" data-open-panel="repaso-form">+ Repaso</button>
        <button type="button" class="btn btn--earth btn--sm" data-open-panel="iatf-form">+ Protocolo IATF</button>
      </div>

      ${state.notice ? `<div class="status-banner status-banner--ok repro-notice" role="status">${esc(state.notice)}</div>` : ''}
      ${renderActivePanelHTML()}
      ${IATF.renderSectionHTML()}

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
          r.tipo_parto || '',
          (r.paternidad_resuelta && r.paternidad_resuelta.padre_texto) || '',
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
    pendientes.sort((a, b) => {
      if (a.derived.tieneDudosaPendiente !== b.derived.tieneDudosaPendiente) {
        return a.derived.tieneDudosaPendiente ? -1 : 1;
      }
      return b.derived.pendienteRef.days - a.derived.pendienteRef.days;
    });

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
          <p class="form-hint">Jornada masiva por lote, diagnósticos con FPP editable, partos y crías.</p>
        </div>
      </div>

      <div class="repro-action-bar repro-action-bar--4">
        <button type="button" class="btn btn--earth btn--sm" data-open-panel="palp-masiva">Palpación masiva</button>
        <button type="button" class="btn btn--primary btn--sm" data-open-panel="diag-form">+ Diagnóstico</button>
        <button type="button" class="btn btn--primary btn--sm" data-open-pa="parto">+ Parto</button>
        <button type="button" class="btn btn--danger-outline btn--sm" data-open-pa="aborto">+ Aborto</button>
      </div>

      ${state.notice ? `<div class="status-banner status-banner--ok repro-notice" role="status">${esc(state.notice)}</div>` : ''}
      ${renderRecentPartoBannerHTML()}
      ${renderActivePanelHTML()}

      <section class="field-card repro-agenda-card">
        <h3 class="field-card__title">Pendientes de diagnóstico (${pendientes.length})</h3>
        ${pendientes.length > 0 ? `
          <div class="repro-agenda-list">
            ${pendientes.map(({ animal, derived }) => {
              const ref = derived.pendienteRef;
              const tags = [];
              if (derived.tieneDudosaPendiente) tags.push('Dudosa');
              if (derived.listaEco && !derived.tieneDudosaPendiente) tags.push('Eco');
              if (derived.listaPalp && !derived.tieneDudosaPendiente) tags.push('Palp');
              const srcTxt = ref.source === 'dudosa'
                ? 'Re-chequeo desde'
                : (ref.source === 'repaso' ? 'Repaso del' : 'IA del');
              return `
                <button type="button" class="repro-agenda-item" data-agenda-diag="${esc(animal.id)}">
                  <div class="repro-agenda-item__body">
                    <strong>${esc(formatAnimalLabel(animal))}</strong>
                    <span>${esc(srcTxt)} ${esc(formatDateShort(ref.fecha))} · ${ref.days} d · ${esc(tags.join(' / '))}</span>
                  </div>
                  <span class="repro-pill ${derived.tieneDudosaPendiente ? 'repro-pill--warn' : 'repro-pill--ok'}">${derived.tieneDudosaPendiente ? 'Re-chequear' : 'Diagnosticar'}</span>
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

  function buildDiagServiceBoxHTML(calc) {
    if (!calc || !calc.compatible || !calc.compatible.service) {
      return '<p class="form-hint" style="margin:0;">Sin servicio previo compatible en los registros; puedes ingresar edad fetal o FPP manualmente.</p>';
    }
    const srv = calc.compatible;
    const srvAgeHint = (srv.dias_desde_servicio !== null && srv.dias_desde_servicio >= 1 && srv.dias_desde_servicio <= 320)
      ? srv.dias_desde_servicio
      : null;
    const deltaTxt = srv.delta_dias !== null ? ` (dif. ${srv.delta_dias} d)` : '';
    return `
      <div class="repro-service-match">
        <label class="repro-service-match__check">
          <input type="checkbox" id="repro-diag-use-service"${calc.linked ? ' checked' : ''}>
          <span>Vincular: <strong>${esc(srv.label)}</strong>${esc(deltaTxt)}</span>
        </label>
        ${(calc.ageResult.empty && srvAgeHint !== null) ? `
          <button type="button" class="btn-link" data-diag-use-service-age="${srvAgeHint}" style="margin-top:4px;">
            Confirmar edad fetal desde este servicio (${srvAgeHint} d)
          </button>
        ` : ''}
      </div>
    `;
  }

  function buildDiagFppSummaryHTML(calc, isManual) {
    if (!calc || !calc.fpp) {
      return '<p class="form-hint" style="margin:0;">Ingresa la edad fetal o vincula un servicio para calcular la FPP y ventana probable (±7 d).</p>';
    }
    const concTxt = calc.fechaConcepcion ? `Concepción est.: ${formatDateDisplay(calc.fechaConcepcion)} · ` : '';
    const manualBadge = isManual ? ' (editada)' : ` (${calc.diasGestacionRaza} d)`;
    return `
      <div class="repro-fpp-preview-inner">
        <div><strong>FPP${esc(manualBadge)}:</strong> ${esc(formatDateDisplay(calc.fpp))}</div>
        <div class="repro-fpp-preview-sub">${esc(concTxt)}Ventana probable (±7 d): <strong>${esc(formatDateDisplay(calc.fppMin))} al ${esc(formatDateDisplay(calc.fppMax))}</strong></div>
        ${isManual && calc.fppAuto ? `<button type="button" class="btn-link" data-diag-recalc-fpp="1" style="margin-top:2px;">Recalcular (${esc(formatDateShort(calc.fppAuto))})</button>` : ''}
      </div>
    `;
  }

  function buildDiagAgeHintText(calc, unit) {
    if (!calc || !calc.ageResult) return '1 mes = 30 días (rango 1 a 320 días).';
    if (!calc.ageResult.valid) return calc.ageResult.error;
    if (calc.ageResult.empty) return '1 mes = 30 días (rango 1 a 320 días).';
    if (unit === 'meses') {
      return `Equivale a ${calc.ageResult.days} días de gestación (1 mes = 30 días).`;
    }
    return `Equivale a ~${(calc.ageResult.days / 30).toFixed(1)} meses (1 mes = 30 días).`;
  }

  function buildPartoPaternityPreviewHTML(animalId, fecha) {
    if (!animalId || !parseLocalDateParts(fecha)) {
      return '<p class="form-hint" style="margin:0;">Seleccione madre y fecha para revisar la paternidad automática.</p>';
    }
    const pat = resolveCalvingPaternity(animalId, fecha, state.records, state.animalsById);
    if (pat.origen === 'sin_confirmar') {
      return `
        <div class="repro-lock repro-lock--info" role="status" style="margin-top:0;">
          <p class="repro-lock__msg">${esc(pat.motivo)}</p>
        </div>
      `;
    }
    return `
      <div class="repro-linked-note" style="margin-top:0;">
        <strong>Padre detectado:</strong> ${esc(pat.padre_texto)} — ${esc(pat.motivo)}.
      </div>
    `;
  }

  function refreshLiveLocksAndPreviews() {
    if (!state.activePanel || !state.formDraft) return;
    syncDraftFromDOM();
    const d = state.formDraft;

    if (state.activePanel === 'celo-form') {
      const previewEl = document.getElementById('repro-ampm-preview');
      if (previewEl) {
        const preview = computeAmPmWindow(d.fecha || getTodayLocalISO(), d.franja || 'AM', getTodayLocalISO(), getCurrentLocalFranja());
        previewEl.innerHTML = `<strong>Regla AM/PM:</strong> ${esc(preview ? preview.summaryText : 'Seleccione fecha y franja.')}`;
      }
    }

    if (state.activePanel === 'diag-form') {
      const wrap = document.getElementById('repro-diag-prenada-wrap');
      if (wrap) wrap.hidden = d.resultado !== 'prenada';
      const noteEl = document.getElementById('repro-diag-res-note');
      if (noteEl) {
        noteEl.textContent = d.resultado === 'dudosa'
          ? 'No marca a la hembra como Preñada ni cierra el servicio previo; queda pendiente de re-chequeo.'
          : d.resultado === 'vacia'
            ? 'Cierra cualquier preñez previa vigente.'
            : '';
        noteEl.hidden = d.resultado === 'prenada';
      }
      if (d.resultado === 'prenada') {
        const calc = computeDiagCalc(
          d.animal_id,
          d.fecha,
          d.edad_valor,
          d.edad_unidad,
          d.dias_gestacion_raza,
          d.use_linked_service,
          d.fpp,
          d.fpp_manual,
          state.records,
          state.reproConfig
        );
        const srvBox = document.getElementById('repro-diag-service-box');
        if (srvBox) srvBox.innerHTML = buildDiagServiceBoxHTML(calc);
        const ageHint = document.getElementById('repro-diag-age-hint');
        if (ageHint) {
          ageHint.textContent = buildDiagAgeHintText(calc, d.edad_unidad);
          ageHint.classList.toggle('is-error', !calc.ageResult.valid);
        }
        const fppInput = document.getElementById('repro-diag-fpp');
        if (fppInput && !d.fpp_manual && document.activeElement !== fppInput) {
          fppInput.value = calc.fppAuto || '';
        }
        document.querySelectorAll('[data-diag-gest-preset]').forEach((b) => {
          const active = Number(b.getAttribute('data-diag-gest-preset')) === Number(d.dias_gestacion_raza) && !d.fpp_manual;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        const fppSum = document.getElementById('repro-diag-fpp-summary');
        if (fppSum) fppSum.innerHTML = buildDiagFppSummaryHTML(calc, d.fpp_manual);
      }
    }

    if (state.activePanel === 'parto-aborto-form' && d.evento_tipo !== TIPOS.ABORTO) {
      const patPrev = document.getElementById('repro-pa-paternity-preview');
      if (patPrev) patPrev.innerHTML = buildPartoPaternityPreviewHTML(d.animal_id, d.fecha);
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
    const resultado = (d.resultado === 'vacia' || d.resultado === 'dudosa') ? d.resultado : 'prenada';
    let payload = {
      tipo: TIPOS.DIAGNOSTICO,
      animal_id: female.id,
      fecha: d.fecha,
      metodo: d.metodo === 'palpacion' ? 'palpacion' : 'eco',
      resultado,
      dias_gestacion: null,
      fecha_concepcion_estimada: '',
      servicio_id: null,
      servicio_tipo: '',
      dias_gestacion_raza: null,
      fpp: '',
      notas: String(d.notas || '').trim(),
      deleted: false
    };

    if (resultado === 'prenada') {
      const calc = computeDiagCalc(
        female.id,
        d.fecha,
        d.edad_valor,
        d.edad_unidad,
        d.dias_gestacion_raza,
        d.use_linked_service,
        d.fpp,
        d.fpp_manual,
        state.records,
        state.reproConfig
      );
      if (!calc.ageResult.valid) {
        state.formError = calc.ageResult.error;
        rerenderActiveTab();
        return;
      }
      if (d.fpp_manual && d.fpp && !parseLocalDateParts(d.fpp)) {
        state.formError = 'La fecha probable de parto (FPP) no es válida.';
        rerenderActiveTab();
        return;
      }
      payload = Object.assign(payload, {
        dias_gestacion: calc.diasGestacion,
        fecha_concepcion_estimada: calc.fechaConcepcion || '',
        servicio_id: calc.linked && calc.compatible.servicio_id ? calc.compatible.servicio_id : null,
        servicio_tipo: calc.linked && calc.compatible.servicio_tipo ? calc.compatible.servicio_tipo : '',
        dias_gestacion_raza: calc.diasGestacionRaza,
        fpp: calc.fpp || ''
      });
    }

    state.isSaving = true;
    state.formError = '';
    const btn = document.getElementById('btn-save-repro-diag');
    if (btn) btn.disabled = true;
    try {
      await DB.put('reproduccion', payload);
      await reloadFromDB();
      await host.refreshStats();
      const resLabel = resultado === 'prenada' ? 'Preñada' : (resultado === 'dudosa' ? 'Dudosa' : 'Vacía');
      state.notice = `Diagnóstico guardado: ${formatAnimalLabel(female)} → ${resLabel}.${payload.fpp ? ` FPP: ${formatDateDisplay(payload.fpp)}.` : ''}`;
      host.showToast(`Diagnóstico guardado (${resLabel}).`);
      closeActivePanel({ rerender: true });
    } catch (err) {
      host.reportError(err, 'Error guardando diagnóstico');
    } finally {
      state.isSaving = false;
      const btnAfter = document.getElementById('btn-save-repro-diag');
      if (btnAfter) btnAfter.disabled = false;
    }
  }

  async function handleSaveBulkPalpacion() {
    if (state.isSaving) return;
    syncDraftFromDOM();
    const d = state.formDraft;
    if (!d || !d.entries) return;
    const today = getTodayLocalISO();
    if (!parseLocalDateParts(d.fecha) || d.fecha > today) {
      state.formError = 'Seleccione una fecha válida para la jornada (no futura).';
      rerenderActiveTab();
      return;
    }
    const entriesKeys = Object.keys(d.entries);
    if (entriesKeys.length === 0) {
      state.formError = 'Marque al menos una hembra antes de guardar la jornada.';
      rerenderActiveTab();
      return;
    }

    const metodo = d.metodo === 'eco' ? 'eco' : 'palpacion';
    const payloads = [];
    for (let i = 0; i < entriesKeys.length; i += 1) {
      const animalId = entriesKeys[i];
      const entry = d.entries[animalId];
      if (!entry) continue;
      const female = state.animalsById.get(animalId);
      if (!female || !isActiveAnimal(female) || !isFemale(female)) continue;
      const resultado = (entry.resultado === 'vacia' || entry.resultado === 'dudosa') ? entry.resultado : 'prenada';
      const item = {
        animal_id: female.id,
        fecha: d.fecha,
        metodo,
        resultado,
        dias_gestacion: null,
        fecha_concepcion_estimada: '',
        servicio_id: null,
        servicio_tipo: '',
        dias_gestacion_raza: null,
        fpp: '',
        notas: String(entry.notas || '').trim()
      };

      if (resultado === 'prenada') {
        const calc = computeDiagCalc(
          female.id,
          d.fecha,
          entry.edad_valor,
          entry.edad_unidad,
          entry.dias_gestacion_raza,
          entry.use_linked_service,
          entry.fpp,
          entry.fpp_manual,
          state.records,
          state.reproConfig
        );
        if (!calc.ageResult.valid) {
          state.formError = `${formatAnimalLabel(female)}: ${calc.ageResult.error}`;
          rerenderActiveTab();
          return;
        }
        if (entry.fpp_manual && entry.fpp && !parseLocalDateParts(entry.fpp)) {
          state.formError = `${formatAnimalLabel(female)}: la fecha probable de parto (FPP) no es válida.`;
          rerenderActiveTab();
          return;
        }
        item.dias_gestacion = calc.diasGestacion;
        item.fecha_concepcion_estimada = calc.fechaConcepcion || '';
        item.servicio_id = calc.linked && calc.compatible.servicio_id ? calc.compatible.servicio_id : null;
        item.servicio_tipo = calc.linked && calc.compatible.servicio_tipo ? calc.compatible.servicio_tipo : '';
        item.dias_gestacion_raza = calc.diasGestacionRaza;
        item.fpp = calc.fpp || '';
      }

      payloads.push(item);
    }

    if (payloads.length === 0) {
      state.formError = 'No hay hembras activas válidas para guardar en esta jornada.';
      rerenderActiveTab();
      return;
    }

    state.isSaving = true;
    state.formError = '';
    const btn = document.getElementById('btn-save-bulk-palp');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Guardando…';
    }
    try {
      const saved = await DB.saveBulkDiagnosticos(payloads);
      await reloadFromDB();
      await host.refreshStats();
      const cPren = saved.filter((r) => r.resultado === 'prenada').length;
      const cVac = saved.filter((r) => r.resultado === 'vacia').length;
      const cDud = saved.filter((r) => r.resultado === 'dudosa').length;
      state.notice = `Jornada guardada (${saved.length}): ${cPren} preñada(s), ${cVac} vacía(s), ${cDud} dudosa(s).`;
      host.showToast(`Jornada guardada (${saved.length} diagnósticos).`);
      closeActivePanel({ rerender: true });
    } catch (err) {
      host.reportError(err, 'Error guardando jornada masiva');
    } finally {
      state.isSaving = false;
      const btnAfter = document.getElementById('btn-save-bulk-palp');
      if (btnAfter) {
        const count = (state.formDraft && state.formDraft.entries) ? Object.keys(state.formDraft.entries).length : 0;
        btnAfter.disabled = count === 0;
        btnAfter.textContent = `Guardar jornada (${count})`;
      }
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

    let payload;
    if (eventoTipo === TIPOS.PARTO) {
      const resultado = (d.resultado === 'muerta' || d.resultado === 'mellizos') ? d.resultado : 'viva';
      const tipoParto = (d.tipo_parto === 'asistido' || d.tipo_parto === 'distocia') ? d.tipo_parto : 'normal';
      const sexo1 = d.cria_sexo_1 === 'Macho' ? 'Macho' : 'Hembra';
      const sexo2 = d.cria_sexo_2 === 'Macho' ? 'Macho' : 'Hembra';
      const criasSexo = resultado === 'mellizos' ? [sexo1, sexo2] : [sexo1];
      const pat = resolveCalvingPaternity(female.id, d.fecha, state.records, state.animalsById);
      payload = {
        tipo: TIPOS.PARTO,
        animal_id: female.id,
        fecha: d.fecha,
        resultado,
        crias_sexo: criasSexo,
        tipo_parto: tipoParto,
        crias_ids: [],
        paternidad_resuelta: {
          origen: pat.origen,
          padre_id: pat.padre_id,
          padre_texto: pat.padre_texto,
          servicio_id: pat.servicio_id,
          lote_pajilla_id: pat.lote_pajilla_id
        },
        notas: String(d.notas || '').trim(),
        deleted: false
      };
    } else {
      payload = {
        tipo: TIPOS.ABORTO,
        animal_id: female.id,
        fecha: d.fecha,
        notas: String(d.notas || '').trim(),
        deleted: false
      };
    }

    state.isSaving = true;
    state.formError = '';
    const btn = document.getElementById('btn-save-repro-pa');
    if (btn) btn.disabled = true;
    try {
      const saved = await DB.put('reproduccion', payload);
      await reloadFromDB();
      await host.refreshStats();
      if (eventoTipo === TIPOS.PARTO && (payload.resultado === 'viva' || payload.resultado === 'mellizos')) {
        state.recentPartoId = saved.id;
      } else {
        state.recentPartoId = null;
      }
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
     Modal Compacto de Creación de Cría y Navegación a Ficha
     ======================================================================== */

  function getBreedOptions() {
    const hato = global.CG_HATO;
    if (hato && Array.isArray(hato.BREED_OPTIONS) && hato.BREED_OPTIONS.length > 0) {
      return hato.BREED_OPTIONS;
    }
    return FALLBACK_BREED_OPTIONS;
  }

  function getCategoriesForSex(sexo) {
    const hato = global.CG_HATO;
    if (hato && hato.CATEGORIES_BY_SEX && Array.isArray(hato.CATEGORIES_BY_SEX[sexo])) {
      return hato.CATEGORIES_BY_SEX[sexo];
    }
    return sexo === 'Macho' ? ['Ternero', 'Novillo', 'Toro'] : ['Vaca', 'Novilla', 'Ternera'];
  }

  function findActiveDuplicateByChapeta(chapeta) {
    const norm = DB.normalizeChapeta(chapeta);
    if (!norm) return null;
    return state.animals.find((a) => (
      a &&
      a.deleted !== true &&
      (a.estado || 'Activo') === 'Activo' &&
      DB.normalizeChapeta(a.chapeta) === norm
    )) || null;
  }

  function getEffectivePartoPaternity(parto) {
    if (!parto) {
      return {
        origen: 'sin_confirmar',
        padre_id: '',
        padre_texto: '',
        servicio_id: null,
        lote_pajilla_id: null,
        motivo: 'Padre sin confirmar automáticamente (puedes ingresarlo manualmente)'
      };
    }
    const stored = parto.paternidad_resuelta;
    if (stored && typeof stored === 'object' && stored.origen) {
      return {
        origen: stored.origen,
        padre_id: String(stored.padre_id || '').trim(),
        padre_texto: String(stored.padre_texto || '').trim(),
        servicio_id: stored.servicio_id || null,
        lote_pajilla_id: stored.lote_pajilla_id || null,
        motivo: stored.origen === 'ia'
          ? `Resuelto desde IA${stored.padre_texto ? `: ${stored.padre_texto}` : ''}`
          : stored.origen === 'repaso_unico'
            ? `Resuelto desde repaso con toro único${stored.padre_texto ? `: ${stored.padre_texto}` : ''}`
            : 'Padre sin confirmar automáticamente (puedes ingresarlo manualmente)'
      };
    }
    return resolveCalvingPaternity(parto.animal_id, parto.fecha, state.records, state.animalsById, parto.id);
  }

  function buildCalfDraftFromParto(parto, slotIndex) {
    syncAnimalsSnapshot();
    const mother = parto.animal_id ? state.animalsById.get(parto.animal_id) : null;
    const criasSexo = Array.isArray(parto.crias_sexo) ? parto.crias_sexo : [];
    const defaultSexo = criasSexo[slotIndex] === 'Macho' ? 'Macho' : 'Hembra';
    const defaultCategoria = defaultSexo === 'Macho' ? 'Ternero' : 'Ternera';
    const paternity = getEffectivePartoPaternity(parto);

    const madreId = mother ? mother.id : String(parto.animal_id || '').trim();
    const madreTxt = mother ? formatFatherShortFromAnimal(mother) : '';

    const padreId = paternity.origen === 'repaso_unico' ? paternity.padre_id : '';
    const padreTxt = (paternity.origen === 'repaso_unico' || paternity.origen === 'ia') ? paternity.padre_texto : '';

    const breeds = getBreedOptions();
    const rawRaza = mother && mother.raza ? String(mother.raza).trim() : '';
    let razaPreset = '';
    let razaCustom = '';
    if (rawRaza) {
      if (breeds.includes(rawRaza)) {
        razaPreset = rawRaza;
      } else {
        razaPreset = 'Otra';
        razaCustom = rawRaza === 'Otra' ? '' : rawRaza;
      }
    }

    const hato = global.CG_HATO;
    const ultimoHierro = (hato && typeof hato.getUltimoHierro === 'function')
      ? String(hato.getUltimoHierro() || '').trim()
      : '';

    const draft = {
      chapeta: '',
      nombre: '',
      sexo: defaultSexo,
      categoria: defaultCategoria,
      fecha_nacimiento: String(parto.fecha || getTodayLocalISO()).trim(),
      lote: mother && mother.lote ? String(mother.lote).trim() : '',
      razaPreset,
      razaCustom,
      hierro: ultimoHierro,
      madre_id: madreId,
      madre: madreTxt,
      padre_id: padreId,
      padre: padreTxt,
      observaciones: ''
    };
    return { draft, paternity };
  }

  function buildCalfModalSnapshot(draft) {
    return draft ? JSON.stringify(draft) : '';
  }

  function syncCalfModalDraftFromDOM() {
    if (!state.calfModal || !state.calfModal.draft || typeof document === 'undefined') return;
    const modal = document.getElementById('repro-calf-modal');
    if (!modal) return;
    const d = state.calfModal.draft;
    const val = (id) => {
      const el = modal.querySelector(`#${id}`);
      return el ? el.value : null;
    };
    const chap = val('repro-calf-chapeta');
    const nom = val('repro-calf-nombre');
    const nac = val('repro-calf-nacimiento');
    const lote = val('repro-calf-lote');
    const rz = val('repro-calf-raza');
    const rzOtra = val('repro-calf-raza-otra');
    const hie = val('repro-calf-hierro');
    const madreSel = val('repro-calf-madre-sel');
    const madreTxt = val('repro-calf-madre-txt');
    const padreSel = val('repro-calf-padre-sel');
    const padreTxt = val('repro-calf-padre-txt');
    const obs = val('repro-calf-obs');
    if (chap !== null) d.chapeta = chap;
    if (nom !== null) d.nombre = nom;
    if (nac !== null) d.fecha_nacimiento = nac;
    if (lote !== null) d.lote = lote;
    if (rz !== null) d.razaPreset = rz;
    if (rzOtra !== null) d.razaCustom = rzOtra;
    if (hie !== null) d.hierro = hie;
    if (madreSel !== null) d.madre_id = madreSel;
    if (madreTxt !== null) d.madre = madreTxt;
    if (padreSel !== null) d.padre_id = padreSel;
    if (padreTxt !== null) d.padre = padreTxt;
    if (obs !== null) d.observaciones = obs;
  }

  function hasCalfModalUnsavedChanges() {
    if (!state.calfModal || !state.calfModal.draft) return false;
    syncCalfModalDraftFromDOM();
    return buildCalfModalSnapshot(state.calfModal.draft) !== state.calfModal.initialSnapshot;
  }

  function discardCalfModalChanges() {
    if (typeof document !== 'undefined') {
      const el = document.getElementById('repro-calf-modal');
      if (el) {
        if (state.calfModal && typeof state.calfModal.prevBodyOverflow === 'string') {
          document.body.style.overflow = state.calfModal.prevBodyOverflow;
        } else {
          document.body.style.overflow = '';
        }
        el.remove();
      }
    }
    state.calfModal = null;
  }

  function closeCalfModal(options = {}) {
    if (!state.calfModal) return;
    const prevOverflow = state.calfModal.prevBodyOverflow || '';
    const prevFocus = state.calfModal.prevFocus || null;
    state.calfModal = null;

    if (typeof document !== 'undefined') {
      const el = document.getElementById('repro-calf-modal');
      if (el) el.remove();
      document.body.style.overflow = prevOverflow;
    }

    if (!(options && options.fromPopState) && typeof host.notifyOverlayClosed === 'function') {
      host.notifyOverlayClosed(REPRO_CALF_MODAL_OVERLAY_TYPE, {
        syncHistory: !(options && options.syncHistory === false)
      });
    }

    if (!(options && options.silent) && prevFocus && typeof prevFocus.focus === 'function') {
      try { prevFocus.focus(); } catch (_e) { /* noop */ }
    }
  }

  function handleCalfModalClose(options = {}) {
    if (!state.calfModal) return true;
    if (options && options.silent) {
      discardCalfModalChanges();
      return true;
    }
    if (state.calfModal.isSaving) {
      if (options && options.fromPopState && typeof host.pushOverlay === 'function') {
        host.pushOverlay(REPRO_CALF_MODAL_OVERLAY_TYPE, handleCalfModalClose);
      }
      return false;
    }
    const fromPopState = Boolean(options && options.fromPopState);
    if (hasCalfModalUnsavedChanges()) {
      if (fromPopState && typeof host.pushOverlay === 'function') {
        host.pushOverlay(REPRO_CALF_MODAL_OVERLAY_TYPE, handleCalfModalClose);
      }
      if (typeof host.openConfirmModal === 'function') {
        host.openConfirmModal({
          pushHistory: true,
          unwindBeforeLeave: true,
          title: 'Cambios sin guardar',
          message: 'Tienes datos sin guardar en la ficha de la cría. ¿Quieres descartarlos?',
          stayLabel: 'Seguir editando',
          leaveLabel: 'Descartar',
          onLeave: () => {
            closeCalfModal({ syncHistory: true });
          }
        });
        return false;
      }
    }
    closeCalfModal({
      fromPopState,
      syncHistory: !(options && options.syncHistory === false)
    });
    return true;
  }

  function refreshCalfModalDupWarning(modal) {
    if (!modal || !state.calfModal || !state.calfModal.draft) return;
    const warnEl = modal.querySelector('#repro-calf-dup-warning');
    if (!warnEl) return;
    const dup = findActiveDuplicateByChapeta(state.calfModal.draft.chapeta);
    if (!dup) {
      warnEl.innerHTML = '';
      return;
    }
    warnEl.innerHTML = `
      <div class="warning-box" role="alert" style="margin-top:6px;">
        <strong>Chapeta ya registrada en activos</strong>
        <div>Ya existe <strong>#${esc(dup.chapeta)}</strong>${dup.nombre ? ` (${esc(dup.nombre)})` : ''}. Use una chapeta distinta.</div>
      </div>
    `;
  }

  function renderCalfModalContent() {
    if (typeof document === 'undefined' || !state.calfModal) return;
    let modal = document.getElementById('repro-calf-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'repro-calf-modal';
      modal.className = 'repro-modal-backdrop';
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
      modal.setAttribute('aria-labelledby', 'repro-calf-modal-title');
      document.body.appendChild(modal);
      bindCalfModalEvents(modal);
    }

    const cm = state.calfModal;
    const d = cm.draft;
    const today = getTodayLocalISO();
    const breeds = getBreedOptions();
    const lotes = state.lotesList.slice();
    if (d.lote && !lotes.includes(d.lote)) lotes.push(d.lote);
    const femaleOptions = state.animals.filter((a) => a && a.deleted !== true && isFemale(a));
    const maleOptions = state.animals.filter((a) => a && a.deleted !== true && isMale(a));
    const pat = cm.paternityInfo;
    const patIsUnconfirmed = !pat || pat.origen === 'sin_confirmar';
    const slotLabel = cm.maxCrias === 2 ? ` (cría ${cm.currentCreatedCount + 1}/2)` : '';
    const dup = findActiveDuplicateByChapeta(d.chapeta);
    const categories = getCategoriesForSex(d.sexo);

    modal.innerHTML = `
      <div class="repro-modal-dialog field-card">
        <div class="repro-modal-header">
          <div>
            <h2 id="repro-calf-modal-title" class="inline-panel__title" style="margin:0;">Crear ficha de la cría${esc(slotLabel)}</h2>
            <p class="form-hint" style="margin:2px 0 0;">Todos los campos son editables antes de guardar.</p>
          </div>
          <button type="button" class="btn btn--secondary btn--sm" data-calf-cancel="1" aria-label="Cerrar formulario">Cerrar</button>
        </div>

        <form id="form-repro-calf" class="repro-modal-body" novalidate>
          ${cm.error ? `<div class="status-banner status-banner--error" role="alert" style="margin-top:0;margin-bottom:10px;">${esc(cm.error)}</div>` : ''}

          <div class="form-grid form-grid--two">
            <div class="form-field">
              <label class="form-label" for="repro-calf-chapeta">Chapeta / Número *</label>
              <input type="text" id="repro-calf-chapeta" class="form-input" maxlength="40" required autocomplete="off" placeholder="Ej. 2045" value="${esc(d.chapeta)}">
              <div id="repro-calf-dup-warning">${dup ? `
                <div class="warning-box" role="alert" style="margin-top:6px;">
                  <strong>Chapeta ya registrada en activos</strong>
                  <div>Ya existe <strong>#${esc(dup.chapeta)}</strong>${dup.nombre ? ` (${esc(dup.nombre)})` : ''}. Use una chapeta distinta.</div>
                </div>
              ` : ''}</div>
            </div>
            <div class="form-field">
              <label class="form-label" for="repro-calf-nombre">Nombre (opcional)</label>
              <input type="text" id="repro-calf-nombre" class="form-input" maxlength="70" autocomplete="off" placeholder="Ej. Lucerita" value="${esc(d.nombre)}">
            </div>
          </div>

          <div class="form-grid form-grid--two" style="margin-top:10px;">
            <div class="form-field">
              <label class="form-label" for="repro-calf-nacimiento">Fecha de nacimiento *</label>
              <input type="date" id="repro-calf-nacimiento" class="form-input" max="${esc(today)}" value="${esc(d.fecha_nacimiento)}" required>
            </div>
            <div class="form-field">
              <span class="form-label">Sexo *</span>
              <div class="segmented-group segmented-group--2" role="group" aria-label="Sexo de la cría">
                <button type="button" class="segmented-btn${d.sexo !== 'Macho' ? ' is-active' : ''}" data-calf-sex="Hembra" aria-pressed="${d.sexo !== 'Macho' ? 'true' : 'false'}">Hembra</button>
                <button type="button" class="segmented-btn${d.sexo === 'Macho' ? ' is-active' : ''}" data-calf-sex="Macho" aria-pressed="${d.sexo === 'Macho' ? 'true' : 'false'}">Macho</button>
              </div>
            </div>
          </div>

          <div class="form-grid form-grid--two" style="margin-top:10px;">
            <div class="form-field">
              <label class="form-label" for="repro-calf-lote">Lote</label>
              <select id="repro-calf-lote" class="form-input form-select">
                <option value=""${!d.lote ? ' selected' : ''}>Sin lote asignado</option>
                ${lotes.map((l) => `<option value="${esc(l)}"${d.lote === l ? ' selected' : ''}>${esc(l)}</option>`).join('')}
              </select>
            </div>
            <div class="form-field">
              <label class="form-label" for="repro-calf-hierro">Hierro / Marca (opcional)</label>
              <input type="text" id="repro-calf-hierro" class="form-input" maxlength="40" placeholder="Ej. HLE" value="${esc(d.hierro)}">
            </div>
          </div>

          <div class="form-grid form-grid--two" style="margin-top:10px;">
            <div class="form-field">
              <label class="form-label" for="repro-calf-raza">Raza / Cruce (opcional)</label>
              <select id="repro-calf-raza" class="form-input form-select">
                <option value=""${!d.razaPreset ? ' selected' : ''}>Sin especificar</option>
                ${breeds.map((b) => `<option value="${esc(b)}"${d.razaPreset === b ? ' selected' : ''}>${esc(b)}</option>`).join('')}
                <option value="Otra"${d.razaPreset === 'Otra' ? ' selected' : ''}>Otra (escribir)</option>
              </select>
            </div>
            <div class="form-field" id="repro-calf-raza-otra-wrap"${d.razaPreset === 'Otra' ? '' : ' hidden'}>
              <label class="form-label" for="repro-calf-raza-otra">Especifique raza / cruce</label>
              <input type="text" id="repro-calf-raza-otra" class="form-input" maxlength="80" value="${esc(d.razaCustom)}">
            </div>
          </div>

          <div class="form-field" style="margin-top:10px;">
            <label class="form-label" for="repro-calf-madre-sel">Madre</label>
            <select id="repro-calf-madre-sel" class="form-input form-select">
              <option value="">Elegir de hembras registradas…</option>
              ${femaleOptions.map((m) => `<option value="${esc(m.id)}"${d.madre_id === m.id ? ' selected' : ''}>${esc(`#${m.chapeta}${m.nombre ? ` — ${m.nombre}` : ''}${m.estado !== 'Activo' ? ` (${m.estado})` : ''}`)}</option>`).join('')}
            </select>
            <input type="text" id="repro-calf-madre-txt" class="form-input" maxlength="80" style="margin-top:6px;" placeholder="Chapeta / nombre de la madre" value="${esc(d.madre)}">
          </div>

          <div class="form-field" style="margin-top:10px;">
            <label class="form-label" for="repro-calf-padre-sel">Padre</label>
            ${patIsUnconfirmed ? `
              <div class="repro-lock repro-lock--info" role="status" style="margin-bottom:6px;">
                <p class="repro-lock__msg">Padre sin confirmar automáticamente (puedes ingresarlo manualmente)</p>
              </div>
            ` : `
              <div class="repro-linked-note" style="margin-top:0;margin-bottom:6px;">
                ${esc(pat.motivo)}
              </div>
            `}
            <select id="repro-calf-padre-sel" class="form-input form-select">
              <option value="">Elegir de machos registrados…</option>
              ${maleOptions.map((p) => `<option value="${esc(p.id)}"${d.padre_id === p.id ? ' selected' : ''}>${esc(`#${p.chapeta}${p.nombre ? ` — ${p.nombre}` : ''}${p.estado !== 'Activo' ? ` (${p.estado})` : ''}`)}</option>`).join('')}
            </select>
            <input type="text" id="repro-calf-padre-txt" class="form-input" maxlength="80" style="margin-top:6px;" placeholder="O escriba toro / pajilla libre" value="${esc(d.padre)}">
          </div>

          <div class="form-field" style="margin-top:10px;">
            <label class="form-label" for="repro-calf-obs">Observaciones (opcional)</label>
            <textarea id="repro-calf-obs" class="form-input form-textarea termo-textarea--compact" maxlength="300" placeholder="Color, peso al nacer, particularidades…">${esc(d.observaciones)}</textarea>
          </div>

          <p class="form-hint" style="margin-top:8px;">Categoría inicial: <strong>${esc(categories.includes(d.categoria) ? d.categoria : categories[0])}</strong> · Estado: <strong>Activo</strong></p>

          <div class="btn-row">
            <button type="submit" id="btn-save-repro-calf" class="btn btn--primary"${cm.isSaving ? ' disabled' : ''}>
              ${cm.isSaving ? 'Guardando…' : 'Guardar ficha de la cría'}
            </button>
            <button type="button" class="btn btn--secondary" data-calf-cancel="1">Cancelar</button>
          </div>
        </form>
      </div>
    `;
  }

  function bindCalfModalEvents(modal) {
    modal.addEventListener('click', (e) => {
      if (e.target === modal || e.target.closest('[data-calf-cancel]')) {
        if (state.calfModal && state.calfModal.isSaving) return;
        if (hasCalfModalUnsavedChanges()) {
          handleCalfModalClose({ fromPopState: false });
        } else {
          closeCalfModal({ syncHistory: true });
        }
        return;
      }

      const sexBtn = e.target.closest('[data-calf-sex]');
      if (sexBtn && state.calfModal && state.calfModal.draft) {
        syncCalfModalDraftFromDOM();
        const nextSex = sexBtn.getAttribute('data-calf-sex') === 'Macho' ? 'Macho' : 'Hembra';
        state.calfModal.draft.sexo = nextSex;
        state.calfModal.draft.categoria = nextSex === 'Macho' ? 'Ternero' : 'Ternera';
        renderCalfModalContent();
      }
    });

    modal.addEventListener('input', (e) => {
      if (!state.calfModal || !state.calfModal.draft) return;
      if (e.target.id === 'repro-calf-chapeta') {
        state.calfModal.draft.chapeta = e.target.value;
        refreshCalfModalDupWarning(modal);
        return;
      }
      if (e.target.id === 'repro-calf-madre-txt') {
        state.calfModal.draft.madre = e.target.value;
        state.calfModal.draft.madre_id = '';
        const sel = modal.querySelector('#repro-calf-madre-sel');
        if (sel) sel.value = '';
        return;
      }
      if (e.target.id === 'repro-calf-padre-txt') {
        state.calfModal.draft.padre = e.target.value;
        state.calfModal.draft.padre_id = '';
        const sel = modal.querySelector('#repro-calf-padre-sel');
        if (sel) sel.value = '';
        return;
      }
      syncCalfModalDraftFromDOM();
    });

    modal.addEventListener('change', (e) => {
      if (!state.calfModal || !state.calfModal.draft) return;
      if (e.target.id === 'repro-calf-raza') {
        state.calfModal.draft.razaPreset = e.target.value;
        const wrap = modal.querySelector('#repro-calf-raza-otra-wrap');
        if (wrap) wrap.hidden = e.target.value !== 'Otra';
        return;
      }
      if (e.target.id === 'repro-calf-madre-sel') {
        const id = e.target.value;
        state.calfModal.draft.madre_id = id;
        const txt = modal.querySelector('#repro-calf-madre-txt');
        if (id && state.animalsById.has(id)) {
          const desc = formatFatherShortFromAnimal(state.animalsById.get(id));
          state.calfModal.draft.madre = desc;
          if (txt) txt.value = desc;
        }
        return;
      }
      if (e.target.id === 'repro-calf-padre-sel') {
        const id = e.target.value;
        state.calfModal.draft.padre_id = id;
        const txt = modal.querySelector('#repro-calf-padre-txt');
        if (id && state.animalsById.has(id)) {
          const desc = formatFatherShortFromAnimal(state.animalsById.get(id));
          state.calfModal.draft.padre = desc;
          if (txt) txt.value = desc;
        }
        return;
      }
      syncCalfModalDraftFromDOM();
    });

    modal.addEventListener('submit', (e) => {
      if (e.target.id === 'form-repro-calf') {
        e.preventDefault();
        handleSaveCalfModal();
      }
    });
  }

  function openCalfModal(partoId, slotIndex = 0) {
    const parto = state.records.find((r) => r && r.deleted !== true && r.id === partoId && r.tipo === TIPOS.PARTO);
    if (!parto) {
      host.showToast('El registro de parto no existe o fue eliminado.');
      return;
    }
    const info = getPartoLimitsAndSlots(parto);
    if (!info.canCreate) {
      host.showToast(info.resultado === 'muerta'
        ? 'No se crea ficha de cría cuando la cría nació muerta.'
        : 'Este parto ya tiene todas sus fichas de cría registradas.');
      return;
    }

    const effectiveSlot = Math.max(0, Math.min(info.criasIds.length, Number(slotIndex) || 0));
    const { draft, paternity } = buildCalfDraftFromParto(parto, effectiveSlot);
    const prevBodyOverflow = typeof document !== 'undefined' ? (document.body.style.overflow || '') : '';
    const prevFocus = typeof document !== 'undefined' ? document.activeElement : null;

    state.calfModal = {
      partoId: parto.id,
      slotIndex: effectiveSlot,
      draft,
      initialSnapshot: buildCalfModalSnapshot(draft),
      error: '',
      isSaving: false,
      paternityInfo: paternity,
      maxCrias: info.maxCrias,
      currentCreatedCount: info.criasIds.length,
      prevBodyOverflow,
      prevFocus
    };

    if (typeof document !== 'undefined') {
      document.body.style.overflow = 'hidden';
    }
    renderCalfModalContent();
    if (typeof host.pushOverlay === 'function') {
      host.pushOverlay(REPRO_CALF_MODAL_OVERLAY_TYPE, handleCalfModalClose);
    }
    setTimeout(() => {
      const inp = document.getElementById('repro-calf-chapeta');
      if (inp && typeof inp.focus === 'function') inp.focus();
    }, 30);
  }

  async function handleSaveCalfModal() {
    if (!state.calfModal || state.calfModal.isSaving) return;
    syncCalfModalDraftFromDOM();
    const cm = state.calfModal;
    const d = cm.draft;
    const today = getTodayLocalISO();

    const chapeta = String(d.chapeta || '').trim();
    if (!chapeta) {
      cm.error = 'La chapeta / número de la cría es obligatoria.';
      renderCalfModalContent();
      const el = document.getElementById('repro-calf-chapeta');
      if (el) el.focus();
      return;
    }
    if (!parseLocalDateParts(d.fecha_nacimiento) || d.fecha_nacimiento > today) {
      cm.error = 'Seleccione una fecha de nacimiento válida (no futura).';
      renderCalfModalContent();
      return;
    }

    const dup = findActiveDuplicateByChapeta(chapeta);
    if (dup) {
      cm.error = `Ya existe un animal activo con la chapeta "#${dup.chapeta}"${dup.nombre ? ` (${dup.nombre})` : ''}. Use una chapeta distinta.`;
      renderCalfModalContent();
      return;
    }

    const razaFinal = d.razaPreset === 'Otra'
      ? String(d.razaCustom || '').trim()
      : String(d.razaPreset || '').trim();
    const hierroFinal = String(d.hierro || '').trim();
    const sexo = d.sexo === 'Macho' ? 'Macho' : 'Hembra';

    cm.isSaving = true;
    cm.error = '';
    const btn = document.getElementById('btn-save-repro-calf');
    if (btn) btn.disabled = true;

    try {
      const { animal: savedCalf, parto: updatedParto } = await DB.createCalfFromCalving(cm.partoId, {
        chapeta,
        nombre: String(d.nombre || '').trim(),
        sexo,
        categoria: sexo === 'Macho' ? 'Ternero' : 'Ternera',
        raza: razaFinal,
        fecha_nacimiento: d.fecha_nacimiento,
        hierro: hierroFinal,
        lote: String(d.lote || '').trim(),
        madre_id: String(d.madre_id || '').trim(),
        madre: String(d.madre || '').trim(),
        padre_id: String(d.padre_id || '').trim(),
        padre: String(d.padre || '').trim(),
        observaciones: String(d.observaciones || '').trim()
      });

      if (hierroFinal) {
        try {
          await DB.setConfigValue('ultimo_hierro', hierroFinal);
        } catch (_cfgErr) { /* noop */ }
      }

      const tasks = [reloadFromDB()];
      if (global.CG_HATO && typeof global.CG_HATO.reloadFromDB === 'function') {
        tasks.push(global.CG_HATO.reloadFromDB({ includePhotos: false }));
      }
      await Promise.all(tasks);
      syncAnimalsSnapshot();
      await host.refreshStats();

      const updatedInfo = getPartoLimitsAndSlots(updatedParto);
      if (!updatedInfo.canCreate && state.recentPartoId === updatedParto.id) {
        state.recentPartoId = null;
      }

      closeCalfModal({ syncHistory: true });
      host.showToast(`Ficha de cría #${savedCalf.chapeta} creada y vinculada al parto.`);

      if (state.activePanel) {
        const listEl = document.getElementById('repro-palp-list');
        if (listEl) listEl.innerHTML = renderPalpListInner();
        const bannerEl = document.getElementById('repro-post-parto-banner');
        if (bannerEl) bannerEl.outerHTML = renderRecentPartoBannerHTML();
      } else if (currentOutlet && currentOutlet.querySelector('#repro-tab-panel')) {
        state.notice = `Cría #${savedCalf.chapeta} creada y vinculada al parto.`;
        rerenderActiveTab();
      } else {
        host.rerenderCurrentView(false);
      }
    } catch (err) {
      cm.isSaving = false;
      if (err && (err.code === 'DUPLICATE_CHAPETA' || err.code === 'CALVING_LIMIT_REACHED' || err.code === 'CALVING_STILLBIRTH' || err.code === 'CALVING_NOT_FOUND' || err.code === 'CHAPETA_REQUIRED')) {
        cm.error = err.message;
        renderCalfModalContent();
      } else {
        host.reportError(err, 'Error creando ficha de la cría');
        const btnAfter = document.getElementById('btn-save-repro-calf');
        if (btnAfter) btnAfter.disabled = false;
      }
    }
  }

  function navigateToCalfFicha(calfId) {
    if (!calfId) return;
    const hato = global.CG_HATO;
    const calf = (hato && typeof hato.getAnimalById === 'function')
      ? hato.getAnimalById(calfId)
      : (state.animalsById.get(calfId) || null);
    if (!calf || calf.deleted === true) {
      host.showToast('La ficha de esta cría fue eliminada o no está disponible.');
      return;
    }
    const returnView = (calf.estado || 'Activo') === 'Activo' ? 'hato-lista' : 'hato-bajas';
    const doNavigate = () => {
      if (hato && typeof hato.setSelectedAnimalId === 'function') {
        hato.setSelectedAnimalId(calf.id, returnView, { tab: 'identidad' });
      }
      host.navigateToView('hato-ficha', { params: { animalId: calf.id, returnView }, skipDirtyCheck: true });
    };
    if (hasUnsavedChanges()) {
      confirmDiscardIfDirty(doNavigate);
      return;
    }
    doNavigate();
  }

  function renderPartoCalfButtonsHTML(rec) {
    if (!rec || rec.tipo !== TIPOS.PARTO) return '';
    const info = getPartoLimitsAndSlots(rec);
    if (info.resultado === 'muerta') return '';

    const parts = [];
    if (info.resultado === 'mellizos') {
      if (info.criasIds.length >= 1) {
        parts.push(`<button type="button" class="btn btn--secondary btn--sm" data-view-calf="${esc(info.criasIds[0])}">Ver cría 1</button>`);
      }
      if (info.criasIds.length >= 2) {
        parts.push(`<button type="button" class="btn btn--secondary btn--sm" data-view-calf="${esc(info.criasIds[1])}">Ver cría 2</button>`);
      }
      if (info.criasIds.length < 2) {
        const nextNum = info.criasIds.length + 1;
        parts.push(`<button type="button" class="btn btn--primary btn--sm" data-create-calf="${esc(rec.id)}" data-calf-slot="${info.criasIds.length}">Crear ficha de cría ${nextNum}/2</button>`);
      }
    } else {
      if (info.criasIds.length >= 1) {
        parts.push(`<button type="button" class="btn btn--secondary btn--sm" data-view-calf="${esc(info.criasIds[0])}">Ver ficha de la cría</button>`);
      } else {
        parts.push(`<button type="button" class="btn btn--primary btn--sm" data-create-calf="${esc(rec.id)}" data-calf-slot="0">Crear ficha de la cría</button>`);
      }
    }

    if (parts.length === 0) return '';
    return `<div class="repro-parto-calf-bar">${parts.join('')}</div>`;
  }

  function renderRecentPartoBannerHTML(filterAnimalId = null) {
    if (!state.recentPartoId) return '';
    const parto = state.records.find((r) => r && r.deleted !== true && r.id === state.recentPartoId && r.tipo === TIPOS.PARTO);
    if (!parto) return '';
    if (filterAnimalId && parto.animal_id !== filterAnimalId) return '';
    const info = getPartoLimitsAndSlots(parto);
    if (!info.canCreate) return '';
    const mother = parto.animal_id ? state.animalsById.get(parto.animal_id) : null;
    const btnLabel = info.resultado === 'mellizos'
      ? `Crear ficha de cría ${info.criasIds.length + 1}/2`
      : 'Crear ficha de la cría';

    return `
      <div id="repro-post-parto-banner" class="repro-post-parto-banner" role="status">
        <div>
          <strong>Parto registrado${mother ? ` · ${esc(formatAnimalLabel(mother))}` : ''}</strong>
          <p class="form-hint" style="margin:2px 0 0;">¿Desea crear ahora la ficha de la cría con los datos del parto?</p>
        </div>
        <div class="btn-row" style="margin-top:8px;">
          <button type="button" class="btn btn--primary btn--sm" data-create-calf="${esc(parto.id)}" data-calf-slot="${info.criasIds.length}">${esc(btnLabel)}</button>
          <button type="button" class="btn btn--secondary btn--sm" data-dismiss-recent-parto="1">Más tarde</button>
        </div>
      </div>
    `;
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
    const faltantesTxt = derived.diasFaltantesParto === null
      ? '—'
      : derived.diasFaltantesParto > 0
        ? `${derived.diasFaltantesParto} d`
        : derived.diasFaltantesParto === 0
          ? 'Hoy'
          : `Pasada ${Math.abs(derived.diasFaltantesParto)} d`;
    const edadFetalTxt = derived.edadFetalActualDias === null
      ? '—'
      : `${derived.edadFetalActualDias} d (~${(derived.edadFetalActualDias / 30).toFixed(1)} m)`;

    return `
      <div class="repro-ficha-root" data-repro-ficha-animal="${esc(animal.id)}">
        ${renderRecentPartoBannerHTML(animal.id)}

        <div class="field-card">
          <div class="repro-ficha-header">
            <div class="repro-ficha-badges">
              <span class="repro-state-badge ${esc(stateCls)}">${esc(derived.estadoLabel)}</span>
              ${derived.tieneDudosaPendiente ? '<span class="repro-pill repro-pill--warn">Dudosa · Re-chequeo pendiente</span>' : ''}
              ${derived.estado === 'servida' && derived.enRepaso ? '<span class="repro-pill repro-pill--warn">En repaso</span>' : ''}
              ${derived.enPuerperio ? `<span class="repro-pill repro-pill--warn">Puerperio (${derived.diasDesdeParto} d posparto)</span>` : ''}
              ${derived.pendienteDiagnostico && !derived.tieneDudosaPendiente ? '<span class="repro-pill repro-pill--ok">Pend. diagnóstico</span>' : ''}
            </div>
            ${derived.ventanaAmPm ? `<p class="repro-event-card__meta" style="margin-top:6px;"><strong>${esc(derived.ventanaAmPm.summaryText)}</strong></p>` : ''}
            ${derived.tieneDudosaPendiente && derived.diagnosticoDudoso ? `<p class="repro-event-card__meta" style="margin-top:6px;">Última evaluación dudosa: <strong>${esc(formatDateDisplay(derived.diagnosticoDudoso.fecha))}</strong> — re-chequeo pendiente.</p>` : ''}
            ${derived.enPuerperio ? `<p class="repro-event-card__meta" style="margin-top:4px;">Días posparto: <strong>${derived.diasDesdeParto} d</strong> (mínimo configurado: ${state.reproConfig.dias_puerperio_min} d).</p>` : ''}
          </div>

          ${derived.estado === 'prenada' && (derived.fppEstimada || derived.edadFetalActualDias !== null) ? `
            <div class="repro-preg-summary">
              ${derived.fppEstimada ? `
                <div class="repro-preg-main">
                  <span class="repro-preg-label">Fecha probable de parto (FPP)</span>
                  <strong class="repro-preg-value">${esc(formatDateDisplay(derived.fppEstimada))}</strong>
                  <span class="repro-preg-window">Ventana probable (±7 d): ${esc(formatDateDisplay(derived.fppMin))} al ${esc(formatDateDisplay(derived.fppMax))}</span>
                </div>
              ` : ''}
              <div class="repro-preg-grid">
                <div class="termo-nitro-stat">
                  <dt>Edad fetal estimada</dt>
                  <dd>${esc(edadFetalTxt)}</dd>
                </div>
                <div class="termo-nitro-stat">
                  <dt>Faltan al parto</dt>
                  <dd>${esc(faltantesTxt)}</dd>
                </div>
              </div>
            </div>
          ` : ''}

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
      if (e.target.closest('[data-dismiss-recent-parto]')) {
        state.recentPartoId = null;
        const banner = root.querySelector('#repro-post-parto-banner');
        if (banner) banner.remove();
        return;
      }

      const createCalfBtn = e.target.closest('[data-create-calf]');
      if (createCalfBtn) {
        const partoId = createCalfBtn.getAttribute('data-create-calf');
        const slotIndex = Number(createCalfBtn.getAttribute('data-calf-slot')) || 0;
        if (partoId) openCalfModal(partoId, slotIndex);
        return;
      }

      const viewCalfBtn = e.target.closest('[data-view-calf]');
      if (viewCalfBtn) {
        const calfId = viewCalfBtn.getAttribute('data-view-calf');
        if (calfId) navigateToCalfFicha(calfId);
        return;
      }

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
      if (IATF.handleClick(e, mainRoot)) {
        return;
      }

      if (e.target.closest('[data-kpi-toggle]')) {
        state.kpisOpen = !state.kpisOpen;
        rerenderActiveTab();
        return;
      }

      const kpiPeriodBtn = e.target.closest('[data-kpi-period]');
      if (kpiPeriodBtn) {
        const nextPeriod = kpiPeriodBtn.getAttribute('data-kpi-period');
        if (nextPeriod === '90d' || nextPeriod === '365d' || nextPeriod === 'all') {
          state.kpiPeriod = nextPeriod;
          rerenderActiveTab();
        }
        return;
      }

      const agendaIatfBtn = e.target.closest('[data-agenda-iatf-id]');
      if (agendaIatfBtn) {
        const protoId = agendaIatfBtn.getAttribute('data-agenda-iatf-id');
        const stepIdxRaw = agendaIatfBtn.getAttribute('data-agenda-iatf-step');
        const stepIdx = stepIdxRaw !== null ? Number(stepIdxRaw) : null;
        if (protoId) {
          confirmDiscardIfDirty(() => {
            openIatfProtocol(protoId, Number.isInteger(stepIdx) ? stepIdx : null);
          });
        }
        return;
      }

      const agendaPartoBtn = e.target.closest('[data-agenda-parto]');
      if (agendaPartoBtn) {
        const animalId = agendaPartoBtn.getAttribute('data-agenda-parto');
        confirmDiscardIfDirty(() => {
          switchTabAndOpenPanel('palpacion', 'parto-aborto-form', { animalId, eventoTipo: TIPOS.PARTO });
        });
        return;
      }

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

      if (e.target.closest('[data-dismiss-recent-parto]')) {
        state.recentPartoId = null;
        const banner = mainRoot.querySelector('#repro-post-parto-banner');
        if (banner) banner.remove();
        return;
      }

      const createCalfBtn = e.target.closest('[data-create-calf]');
      if (createCalfBtn) {
        const partoId = createCalfBtn.getAttribute('data-create-calf');
        const slotIndex = Number(createCalfBtn.getAttribute('data-calf-slot')) || 0;
        if (partoId) openCalfModal(partoId, slotIndex);
        return;
      }

      const viewCalfBtn = e.target.closest('[data-view-calf]');
      if (viewCalfBtn) {
        const calfId = viewCalfBtn.getAttribute('data-view-calf');
        if (calfId) navigateToCalfFicha(calfId);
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
        } else if (state.activePanel === 'diag-form') {
          state.formDraft.use_linked_service = true;
          state.formDraft.fpp_manual = false;
          state.formDraft.fpp = '';
        }
        rerenderActiveTab();
        return;
      }

      if (e.target.closest('[data-action="repro-clear-female"]') && state.formDraft) {
        syncDraftFromDOM();
        state.formDraft.animal_id = '';
        if (state.activePanel === 'ia-form') state.formDraft.celo_id = '';
        if (state.activePanel === 'diag-form') {
          state.formDraft.fpp_manual = false;
          state.formDraft.fpp = '';
        }
        state.femalePickerQuery = '';
        rerenderActiveTab();
        return;
      }

      // Controles de diagnóstico individual
      const diagAgeUnitBtn = e.target.closest('[data-diag-age-unit]');
      if (diagAgeUnitBtn && state.activePanel === 'diag-form' && state.formDraft) {
        syncDraftFromDOM();
        const nextUnit = diagAgeUnitBtn.getAttribute('data-diag-age-unit') === 'meses' ? 'meses' : 'dias';
        if (state.formDraft.edad_unidad !== nextUnit) {
          const conv = convertFetalAgeToDays(state.formDraft.edad_valor, state.formDraft.edad_unidad);
          state.formDraft.edad_unidad = nextUnit;
          if (conv.valid && !conv.empty && conv.days !== null) {
            state.formDraft.edad_valor = nextUnit === 'meses'
              ? String(Math.round((conv.days / 30) * 10) / 10)
              : String(conv.days);
          }
          const valInput = document.getElementById('repro-diag-edad-valor');
          if (valInput) {
            valInput.value = state.formDraft.edad_valor;
            valInput.step = nextUnit === 'meses' ? '0.5' : '1';
            valInput.min = nextUnit === 'meses' ? '0.1' : '1';
            valInput.max = nextUnit === 'meses' ? '10.6' : '320';
            valInput.inputMode = nextUnit === 'meses' ? 'decimal' : 'numeric';
            valInput.placeholder = nextUnit === 'meses' ? 'Ej. 2.5' : 'Ej. 45';
          }
          mainRoot.querySelectorAll('[data-diag-age-unit]').forEach((b) => {
            const active = b.getAttribute('data-diag-age-unit') === nextUnit;
            b.classList.toggle('is-active', active);
            b.setAttribute('aria-pressed', active ? 'true' : 'false');
          });
          refreshLiveLocksAndPreviews();
        }
        return;
      }

      const diagUseSrvAgeBtn = e.target.closest('[data-diag-use-service-age]');
      if (diagUseSrvAgeBtn && state.activePanel === 'diag-form' && state.formDraft) {
        syncDraftFromDOM();
        const days = Number(diagUseSrvAgeBtn.getAttribute('data-diag-use-service-age'));
        if (Number.isInteger(days) && days >= 1 && days <= 320) {
          state.formDraft.edad_unidad = 'dias';
          state.formDraft.edad_valor = String(days);
          state.formDraft.use_linked_service = true;
          state.formDraft.fpp_manual = false;
          state.formDraft.fpp = '';
          const valInput = document.getElementById('repro-diag-edad-valor');
          if (valInput) {
            valInput.value = String(days);
            valInput.step = '1';
            valInput.min = '1';
            valInput.max = '320';
            valInput.inputMode = 'numeric';
            valInput.placeholder = 'Ej. 45';
          }
          mainRoot.querySelectorAll('[data-diag-age-unit]').forEach((b) => {
            const active = b.getAttribute('data-diag-age-unit') === 'dias';
            b.classList.toggle('is-active', active);
            b.setAttribute('aria-pressed', active ? 'true' : 'false');
          });
          refreshLiveLocksAndPreviews();
        }
        return;
      }

      const diagPresetBtn = e.target.closest('[data-diag-gest-preset]');
      if (diagPresetBtn && state.activePanel === 'diag-form' && state.formDraft) {
        syncDraftFromDOM();
        const days = Number(diagPresetBtn.getAttribute('data-diag-gest-preset'));
        if (Number.isInteger(days) && days >= 1) {
          state.formDraft.dias_gestacion_raza = days;
          state.formDraft.fpp_manual = false;
          state.formDraft.fpp = '';
          mainRoot.querySelectorAll('[data-diag-gest-preset]').forEach((b) => {
            const active = Number(b.getAttribute('data-diag-gest-preset')) === days;
            b.classList.toggle('is-active', active);
            b.setAttribute('aria-pressed', active ? 'true' : 'false');
          });
          refreshLiveLocksAndPreviews();
        }
        return;
      }

      if (e.target.closest('[data-diag-recalc-fpp]') && state.activePanel === 'diag-form' && state.formDraft) {
        syncDraftFromDOM();
        state.formDraft.fpp_manual = false;
        state.formDraft.fpp = '';
        refreshLiveLocksAndPreviews();
        return;
      }

      // Controles de parto enriquecido
      const partoResBtn = e.target.closest('[data-parto-resultado]');
      if (partoResBtn && state.activePanel === 'parto-aborto-form' && state.formDraft) {
        syncDraftFromDOM();
        const val = partoResBtn.getAttribute('data-parto-resultado');
        if (val === 'viva' || val === 'muerta' || val === 'mellizos') {
          state.formDraft.resultado = val;
          rerenderActiveTab();
        }
        return;
      }

      const partoTipoBtn = e.target.closest('[data-parto-tipo]');
      if (partoTipoBtn && state.activePanel === 'parto-aborto-form' && state.formDraft) {
        syncDraftFromDOM();
        const val = partoTipoBtn.getAttribute('data-parto-tipo');
        if (val === 'normal' || val === 'asistido' || val === 'distocia') {
          state.formDraft.tipo_parto = val;
          mainRoot.querySelectorAll('[data-parto-tipo]').forEach((b) => {
            const active = b.getAttribute('data-parto-tipo') === val;
            b.classList.toggle('is-active', active);
            b.setAttribute('aria-pressed', active ? 'true' : 'false');
          });
        }
        return;
      }

      const criaSexoBtn = e.target.closest('[data-cria-sexo-idx]');
      if (criaSexoBtn && state.activePanel === 'parto-aborto-form' && state.formDraft) {
        syncDraftFromDOM();
        const idx = criaSexoBtn.getAttribute('data-cria-sexo-idx');
        const sex = criaSexoBtn.getAttribute('data-cria-sexo-val') === 'Macho' ? 'Macho' : 'Hembra';
        if (idx === '2') state.formDraft.cria_sexo_2 = sex;
        else state.formDraft.cria_sexo_1 = sex;
        mainRoot.querySelectorAll(`[data-cria-sexo-idx="${idx}"]`).forEach((b) => {
          const active = b.getAttribute('data-cria-sexo-val') === sex;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        return;
      }

      // Controles de palpación masiva (sin recargar toda la lista)
      const bulkScopeBtn = e.target.closest('[data-bulk-scope]');
      if (bulkScopeBtn && state.activePanel === 'palp-masiva' && state.formDraft) {
        syncDraftFromDOM();
        const nextScope = bulkScopeBtn.getAttribute('data-bulk-scope') === 'todas' ? 'todas' : 'pendientes';
        if (state.formDraft.scope !== nextScope) {
          state.formDraft.scope = nextScope;
          mainRoot.querySelectorAll('[data-bulk-scope]').forEach((b) => {
            const active = b.getAttribute('data-bulk-scope') === nextScope;
            b.classList.toggle('is-active', active);
            b.setAttribute('aria-pressed', active ? 'true' : 'false');
          });
          refreshBulkPalpListOnly(mainRoot);
        }
        return;
      }

      const bulkMarkBtn = e.target.closest('[data-bulk-mark]');
      if (bulkMarkBtn && state.activePanel === 'palp-masiva' && state.formDraft) {
        syncDraftFromDOM();
        const animalId = bulkMarkBtn.getAttribute('data-animal-id');
        const nextRes = bulkMarkBtn.getAttribute('data-bulk-mark');
        if (!animalId || !['prenada', 'vacia', 'dudosa'].includes(nextRes)) return;
        if (!state.formDraft.entries) state.formDraft.entries = {};
        const current = state.formDraft.entries[animalId];
        if (current && current.resultado === nextRes) {
          delete state.formDraft.entries[animalId];
        } else {
          state.formDraft.entries[animalId] = Object.assign(
            {
              resultado: nextRes,
              edad_unidad: 'dias',
              edad_valor: '',
              dias_gestacion_raza: state.reproConfig.dias_gestacion_default,
              fpp: '',
              fpp_manual: false,
              use_linked_service: true,
              notas: ''
            },
            current || {},
            { resultado: nextRes }
          );
        }
        updateBulkRowInPlace(mainRoot, animalId);
        updateBulkFooterSummary(mainRoot);
        return;
      }

      const bulkAgeUnitBtn = e.target.closest('[data-bulk-age-unit]');
      if (bulkAgeUnitBtn && state.activePanel === 'palp-masiva' && state.formDraft && state.formDraft.entries) {
        const animalId = bulkAgeUnitBtn.getAttribute('data-animal-id');
        const nextUnit = bulkAgeUnitBtn.getAttribute('data-bulk-age-unit') === 'meses' ? 'meses' : 'dias';
        const entry = state.formDraft.entries[animalId];
        if (!entry || entry.edad_unidad === nextUnit) return;
        const conv = convertFetalAgeToDays(entry.edad_valor, entry.edad_unidad);
        entry.edad_unidad = nextUnit;
        if (conv.valid && !conv.empty && conv.days !== null) {
          entry.edad_valor = nextUnit === 'meses'
            ? String(Math.round((conv.days / 30) * 10) / 10)
            : String(conv.days);
        }
        const rowEl = mainRoot.querySelector(`[data-bulk-female-row="${animalId}"]`);
        if (rowEl) {
          const valInput = rowEl.querySelector('[data-bulk-age-val]');
          if (valInput) {
            valInput.value = entry.edad_valor;
            valInput.step = nextUnit === 'meses' ? '0.5' : '1';
            valInput.min = nextUnit === 'meses' ? '0.1' : '1';
            valInput.max = nextUnit === 'meses' ? '10.6' : '320';
            valInput.inputMode = nextUnit === 'meses' ? 'decimal' : 'numeric';
            valInput.placeholder = nextUnit === 'meses' ? 'Ej. 2.5' : 'Ej. 45';
          }
          rowEl.querySelectorAll('[data-bulk-age-unit]').forEach((b) => {
            const active = b.getAttribute('data-bulk-age-unit') === nextUnit;
            b.classList.toggle('is-active', active);
            b.setAttribute('aria-pressed', active ? 'true' : 'false');
          });
          updateBulkRowPreviewInPlace(rowEl, animalId);
        }
        return;
      }

      const bulkUseSrvAgeBtn = e.target.closest('[data-bulk-use-service-age]');
      if (bulkUseSrvAgeBtn && state.activePanel === 'palp-masiva' && state.formDraft && state.formDraft.entries) {
        const animalId = bulkUseSrvAgeBtn.getAttribute('data-animal-id');
        const days = Number(bulkUseSrvAgeBtn.getAttribute('data-bulk-use-service-age'));
        const entry = state.formDraft.entries[animalId];
        if (!entry || !Number.isInteger(days) || days < 1 || days > 320) return;
        entry.edad_unidad = 'dias';
        entry.edad_valor = String(days);
        entry.use_linked_service = true;
        entry.fpp_manual = false;
        entry.fpp = '';
        const rowEl = mainRoot.querySelector(`[data-bulk-female-row="${animalId}"]`);
        if (rowEl) {
          updateBulkRowDetailFull(rowEl, animalId);
        }
        return;
      }

      const bulkPresetBtn = e.target.closest('[data-bulk-gest-preset]');
      if (bulkPresetBtn && state.activePanel === 'palp-masiva' && state.formDraft && state.formDraft.entries) {
        const animalId = bulkPresetBtn.getAttribute('data-animal-id');
        const days = Number(bulkPresetBtn.getAttribute('data-bulk-gest-preset'));
        const entry = state.formDraft.entries[animalId];
        if (!entry || !Number.isInteger(days) || days < 1) return;
        entry.dias_gestacion_raza = days;
        entry.fpp_manual = false;
        entry.fpp = '';
        const rowEl = mainRoot.querySelector(`[data-bulk-female-row="${animalId}"]`);
        if (rowEl) {
          rowEl.querySelectorAll('[data-bulk-gest-preset]').forEach((b) => {
            const active = Number(b.getAttribute('data-bulk-gest-preset')) === days;
            b.classList.toggle('is-active', active);
            b.setAttribute('aria-pressed', active ? 'true' : 'false');
          });
          updateBulkRowPreviewInPlace(rowEl, animalId);
        }
        return;
      }

      const bulkRecalcBtn = e.target.closest('[data-bulk-recalc-fpp]');
      if (bulkRecalcBtn && state.activePanel === 'palp-masiva' && state.formDraft && state.formDraft.entries) {
        const animalId = bulkRecalcBtn.getAttribute('data-bulk-recalc-fpp');
        const entry = state.formDraft.entries[animalId];
        if (!entry) return;
        entry.fpp_manual = false;
        entry.fpp = '';
        const rowEl = mainRoot.querySelector(`[data-bulk-female-row="${animalId}"]`);
        if (rowEl) {
          updateBulkRowPreviewInPlace(rowEl, animalId);
        }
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
      if (IATF.handleInput(e, mainRoot)) {
        return;
      }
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
      if (e.target.id === 'repro-bulk-search' && state.activePanel === 'palp-masiva' && state.formDraft) {
        state.formDraft.search = e.target.value;
        if (bulkSearchTimer) clearTimeout(bulkSearchTimer);
        bulkSearchTimer = setTimeout(() => {
          refreshBulkPalpListOnly(mainRoot);
        }, 70);
        return;
      }
      if (state.activePanel === 'diag-form' && state.formDraft && e.target.id === 'repro-diag-fpp') {
        state.formDraft.fpp = e.target.value;
        state.formDraft.fpp_manual = Boolean(e.target.value);
        refreshLiveLocksAndPreviews();
        return;
      }
      if (state.activePanel === 'palp-masiva' && state.formDraft && state.formDraft.entries) {
        const ageValInput = e.target.closest('[data-bulk-age-val]');
        if (ageValInput) {
          const animalId = ageValInput.getAttribute('data-animal-id');
          const entry = state.formDraft.entries[animalId];
          if (entry) {
            entry.edad_valor = ageValInput.value;
            const rowEl = mainRoot.querySelector(`[data-bulk-female-row="${animalId}"]`);
            if (rowEl) updateBulkRowPreviewInPlace(rowEl, animalId);
          }
          return;
        }
        const fppInput = e.target.closest('[data-bulk-fpp]');
        if (fppInput) {
          const animalId = fppInput.getAttribute('data-animal-id');
          const entry = state.formDraft.entries[animalId];
          if (entry) {
            entry.fpp = fppInput.value;
            entry.fpp_manual = Boolean(fppInput.value);
            const rowEl = mainRoot.querySelector(`[data-bulk-female-row="${animalId}"]`);
            if (rowEl) updateBulkRowPreviewInPlace(rowEl, animalId);
          }
          return;
        }
        const notasInput = e.target.closest('[data-bulk-notas]');
        if (notasInput) {
          const animalId = notasInput.getAttribute('data-animal-id');
          const entry = state.formDraft.entries[animalId];
          if (entry) entry.notas = notasInput.value;
          return;
        }
      }
      refreshLiveLocksAndPreviews();
    });

    mainRoot.addEventListener('change', (e) => {
      if (IATF.handleChange(e, mainRoot)) {
        return;
      }
      if (e.target.id === 'repro-kpi-lote') {
        state.kpiLote = String(e.target.value || '').trim() || 'Todos';
        rerenderActiveTab();
        return;
      }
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
      if (e.target.id === 'repro-diag-use-service' && state.activePanel === 'diag-form' && state.formDraft) {
        state.formDraft.use_linked_service = e.target.checked;
        state.formDraft.fpp_manual = false;
        state.formDraft.fpp = '';
        refreshLiveLocksAndPreviews();
        return;
      }
      if (e.target.id === 'repro-diag-fpp' && state.activePanel === 'diag-form' && state.formDraft) {
        state.formDraft.fpp = e.target.value;
        state.formDraft.fpp_manual = Boolean(e.target.value);
        refreshLiveLocksAndPreviews();
        return;
      }
      if (e.target.matches('input[name="repro_diag_resultado"]') && state.activePanel === 'diag-form' && state.formDraft) {
        syncDraftFromDOM();
        refreshLiveLocksAndPreviews();
        return;
      }
      if (e.target.id === 'repro-bulk-lote' && state.activePanel === 'palp-masiva' && state.formDraft) {
        state.formDraft.lote = e.target.value || 'Todos';
        refreshBulkPalpListOnly(mainRoot);
        return;
      }
      if (e.target.id === 'repro-bulk-fecha' && state.activePanel === 'palp-masiva' && state.formDraft) {
        state.formDraft.fecha = e.target.value;
        Object.keys(state.formDraft.entries || {}).forEach((animalId) => {
          const entry = state.formDraft.entries[animalId];
          if (entry && entry.resultado === 'prenada') {
            const rowEl = mainRoot.querySelector(`[data-bulk-female-row="${animalId}"]`);
            if (rowEl) updateBulkRowPreviewInPlace(rowEl, animalId);
          }
        });
        return;
      }
      if (e.target.matches('input[name="repro_bulk_metodo"]') && state.activePanel === 'palp-masiva' && state.formDraft) {
        state.formDraft.metodo = e.target.value === 'eco' ? 'eco' : 'palpacion';
        return;
      }
      if (state.activePanel === 'palp-masiva' && state.formDraft && state.formDraft.entries) {
        const useSrvCb = e.target.closest('[data-bulk-use-service]');
        if (useSrvCb) {
          const animalId = useSrvCb.getAttribute('data-animal-id');
          const entry = state.formDraft.entries[animalId];
          if (entry) {
            entry.use_linked_service = useSrvCb.checked;
            entry.fpp_manual = false;
            entry.fpp = '';
            const rowEl = mainRoot.querySelector(`[data-bulk-female-row="${animalId}"]`);
            if (rowEl) updateBulkRowPreviewInPlace(rowEl, animalId);
          }
          return;
        }
        const fppInput = e.target.closest('[data-bulk-fpp]');
        if (fppInput) {
          const animalId = fppInput.getAttribute('data-animal-id');
          const entry = state.formDraft.entries[animalId];
          if (entry) {
            entry.fpp = fppInput.value;
            entry.fpp_manual = Boolean(fppInput.value);
            const rowEl = mainRoot.querySelector(`[data-bulk-female-row="${animalId}"]`);
            if (rowEl) updateBulkRowPreviewInPlace(rowEl, animalId);
          }
          return;
        }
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
      if (IATF.handleSubmit(e)) {
        return;
      }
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
      } else if (e.target.id === 'form-repro-bulk-palp') {
        e.preventDefault();
        handleSaveBulkPalpacion();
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

  function openIatfProtocol(protocoloId, stepIndex = null, options = {}) {
    if (!protocoloId) return;
    const pushView = Boolean(options && options.pushView);
    if (hasHostRouter && (state.activeTab !== 'servicios' || !currentOutlet)) {
      if (state.activeTab === 'termo' && typeof TERMO.teardown === 'function') {
        TERMO.teardown('repro-celos');
      }
      state.activeTab = 'servicios';
      host.navigateToView('repro-celos', {
        replace: !pushView,
        unwindOverlays: true,
        skipDirtyCheck: true,
        scrollToTop: true,
        onComplete: () => {
          openPanel('iatf-exec', { protocoloId, stepIndex });
        }
      });
      return;
    }
    state.activeTab = 'servicios';
    openPanel('iatf-exec', { protocoloId, stepIndex });
  }

  function openActionPanel(panel, options = {}) {
    if (!panel) return;
    const targetTab = (panel === 'diag-form' || panel === 'palp-masiva' || panel === 'parto-aborto-form')
      ? 'palpacion'
      : 'servicios';
    const tabMeta = TAB_BY_ID[targetTab];
    const pushView = Boolean(options && options.pushView);
    if (hasHostRouter && tabMeta && (state.activeTab !== targetTab || !currentOutlet)) {
      if (state.activeTab === 'termo' && typeof TERMO.teardown === 'function') {
        TERMO.teardown(tabMeta.view);
      }
      state.activeTab = targetTab;
      host.navigateToView(tabMeta.view, {
        replace: !pushView,
        unwindOverlays: true,
        skipDirtyCheck: true,
        scrollToTop: true,
        onComplete: () => {
          openPanel(panel, options);
        }
      });
      return;
    }
    state.activeTab = targetTab;
    openPanel(panel, options);
  }

  function focusSection(sectionKey) {
    if (sectionKey === 'kpis') {
      state.kpisOpen = true;
      rerenderActiveTab();
      setTimeout(() => {
        const el = typeof document !== 'undefined' ? document.getElementById('repro-kpis-section') : null;
        if (el && typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }, 40);
      return;
    }
    const targetId = sectionKey === 'iatf'
      ? 'repro-iatf-section'
      : (sectionKey === 'partos' ? 'repro-agenda-partos-card' : '');
    if (!targetId) return;
    setTimeout(() => {
      const el = typeof document !== 'undefined' ? document.getElementById(targetId) : null;
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }, 40);
  }

  function getSharedAgenda() {
    syncAnimalsSnapshot();
    return buildAgendaData();
  }

  function openAgendaTarget(target) {
    if (!target || typeof target !== 'object') {
      host.navigateToView('repro-agenda');
      return;
    }
    if (target.kind === 'iatf_step' && target.protocoloId) {
      openIatfProtocol(target.protocoloId, typeof target.stepIndex === 'number' ? target.stepIndex : null, { pushView: true });
      return;
    }
    if (target.kind === 'parto') {
      openActionPanel('parto-aborto-form', { animalId: target.animalId || '', eventoTipo: TIPOS.PARTO, pushView: true });
      return;
    }
    if (target.kind === 'ia') {
      openActionPanel('ia-form', { animalId: target.animalId || '', celoId: target.celoId || '', pushView: true });
      return;
    }
    if (target.kind === 'celo') {
      openActionPanel('celo-form', { animalId: target.animalId || '', pushView: true });
      return;
    }
    if (target.kind === 'diag') {
      openActionPanel('diag-form', { animalId: target.animalId || '', pushView: true });
      return;
    }
    if (target.kind === 'termo') {
      host.navigateToView('repro-termo');
      return;
    }
    host.navigateToView('repro-agenda');
  }

  function init(hostApi) {
    if (hostApi && typeof hostApi === 'object') {
      host = Object.assign({}, host, hostApi);
      hasHostRouter = typeof hostApi.navigateToView === 'function';
    }
    if (typeof TERMO.init === 'function') {
      TERMO.init(hostApi);
    }
    IATF.init({
      getRecords: () => state.records,
      getAnimals: () => state.animals,
      getAnimalsById: () => state.animalsById,
      getLotesList: () => state.lotesList,
      getReproConfig: () => state.reproConfig,
      getOperadorNombre: () => state.operadorNombre,
      evaluateReproLocks,
      deriveFemaleReproState,
      reloadAll: async () => {
        await Promise.all([
          reloadFromDB(),
          typeof TERMO.reloadFromDB === 'function' ? TERMO.reloadFromDB() : Promise.resolve()
        ]);
      },
      closePanel: (opts) => closeActivePanel(opts),
      confirmDiscardIfDirty,
      rerender: () => rerenderActiveTab(),
      setNotice: (msg) => {
        state.notice = String(msg || '');
      },
      openExecPanel: (protocoloId, stepIndex) => openIatfProtocol(protocoloId, stepIndex),
      host
    });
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
    if (bulkSearchTimer) {
      clearTimeout(bulkSearchTimer);
      bulkSearchTimer = null;
    }
    IATF.clearTimers();
    if (!nextViewName || !match(nextViewName)) {
      closeCalfModal({ silent: true, fromPopState: true });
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
    if (rawHash === 'repro-celos' || rawHash === 'repro-servicios' || rawHash === 'repro-iatf') {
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
    GESTACION_PRESETS,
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
    hasCalfModalUnsavedChanges,
    discardCalfModalChanges,
    closeCalfModal,
    parseHash,
    // Integración con Ficha del Animal (hato.js) e Inicio (app.js)
    renderAnimalCicloHTML,
    bindAnimalCicloEvents,
    prepareAnimalQuickAction,
    getSharedAgenda,
    openAgendaTarget,
    openIatfProtocol,
    openActionPanel,
    focusSection,
    // Funciones puras exportadas para verificación y pruebas
    getTodayLocalISO,
    getCurrentLocalFranja,
    parseLocalDateParts,
    diffCalendarDays,
    addCalendarDays,
    normalizeIdentityToken,
    computeAmPmWindow,
    isRepasoActivo,
    convertFetalAgeToDays,
    findCompatibleServiceForDiag,
    resolveCalvingPaternity,
    deriveFemaleReproState,
    evaluateReproLocks,
    buildAgendaData,
    computeReproKPIs: ANALYTICS.computeReproKPIs
  });
})(typeof window !== 'undefined' ? window : globalThis);
