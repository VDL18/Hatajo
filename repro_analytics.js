/**
 * Hatajo (Control Ganadero) — Cálculos Puros de Reproducción, Agenda Unificada, IATF y KPIs
 * Sin acceso a DOM · Sin efectos secundarios · Fechas estrictamente en calendario local YYYY-MM-DD
 */
(function (global) {
  'use strict';

  /* ========================================================================
     Constantes de Dominio
     ======================================================================== */

  const REPRODUCTIVE_FEMALE_CATEGORIES = Object.freeze(['Vaca', 'Novilla']);
  const SIN_LOTE_TOKEN = '__SIN_LOTE__';

  const IATF_PRESETS = Object.freeze([
    Object.freeze({
      id: 'convencional',
      label: 'Convencional 3 manejos',
      shortLabel: 'D0 – D8 – D10',
      pasos: Object.freeze([
        Object.freeze({
          dia: 0,
          titulo: 'Dispositivo P4 + BE',
          detalle: 'Aplicación de dispositivo intravaginal P4 + Benzoato de Estradiol',
          es_iatf: false
        }),
        Object.freeze({
          dia: 8,
          titulo: 'Retiro + PGF + CE/eCG',
          detalle: 'Retiro de dispositivo + Prostaglandina + CE / eCG',
          es_iatf: false
        }),
        Object.freeze({
          dia: 10,
          titulo: 'IATF 48 h',
          detalle: 'Inseminación Artificial a Tiempo Fijo (48 h post-retiro)',
          es_iatf: true
        })
      ])
    }),
    Object.freeze({
      id: 'corto',
      label: 'Protocolo corto',
      shortLabel: 'D0 – D7 – D9',
      pasos: Object.freeze([
        Object.freeze({
          dia: 0,
          titulo: 'Dispositivo P4 + BE',
          detalle: 'Aplicación de dispositivo intravaginal P4 + Benzoato de Estradiol',
          es_iatf: false
        }),
        Object.freeze({
          dia: 7,
          titulo: 'Retiro + PGF + CE/eCG',
          detalle: 'Retiro de dispositivo + Prostaglandina + CE / eCG',
          es_iatf: false
        }),
        Object.freeze({
          dia: 9,
          titulo: 'IATF 48 h',
          detalle: 'Inseminación Artificial a Tiempo Fijo (48 h post-retiro)',
          es_iatf: true
        })
      ])
    })
  ]);

  const IATF_EXCLUSION_MOTIVOS = Object.freeze([
    'Perdió dispositivo',
    'Preñada',
    'Enferma / descartada',
    'Otro'
  ]);

  const TIPOS = Object.freeze({
    CELO: 'celo',
    IA: 'ia',
    REPASO: 'repaso_toro',
    DIAGNOSTICO: 'diagnostico',
    PARTO: 'parto',
    ABORTO: 'aborto',
    PROTOCOLO_IATF: 'protocolo_iatf'
  });

  /* ========================================================================
     Utilidades Puras (Fechas Locales, Normalización y Tasas Seguras)
     ======================================================================== */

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

  function normalizeDiagResult(raw) {
    const n = normalizeSearchText(raw);
    if (n === 'prenada' || n === 'preñada' || n === 'positivo' || n === 'positiva') return 'prenada';
    if (n === 'vacia' || n === 'vacía' || n === 'negativo' || n === 'negativa') return 'vacia';
    if (n === 'dudosa' || n === 'dudoso' || n === 'rechequeo' || n === 're-chequeo') return 'dudosa';
    return '';
  }

  function isActiveAnimal(animal) {
    return Boolean(animal && animal.deleted !== true && (animal.estado || 'Activo') === 'Activo');
  }

  function isFemale(animal) {
    return Boolean(animal && animal.sexo === 'Hembra');
  }

  function isReproductiveFemale(animal) {
    if (!isActiveAnimal(animal) || !isFemale(animal)) return false;
    const cat = String(animal.categoria || '').trim();
    return REPRODUCTIVE_FEMALE_CATEGORIES.includes(cat);
  }

  function formatAnimalLabel(animal) {
    if (!animal) return 'Animal no encontrado';
    const name = animal.nombre ? ` ${animal.nombre}` : '';
    return `#${animal.chapeta || 'S/N'}${name}`;
  }

  function safeRate(num, den) {
    const safeNum = Number.isFinite(Number(num)) ? Math.max(0, Math.trunc(Number(num))) : 0;
    const safeDen = Number.isFinite(Number(den)) ? Math.max(0, Math.trunc(Number(den))) : 0;
    if (safeDen <= 0) {
      return {
        num: safeNum,
        den: 0,
        pct: null,
        pctText: 'Sin datos',
        ratioText: `${safeNum}/0`,
        displayText: 'Sin datos'
      };
    }
    const rawPct = Math.round((safeNum / safeDen) * 1000) / 10;
    const pctText = Number.isInteger(rawPct) ? `${rawPct}%` : `${rawPct.toFixed(1)}%`;
    const ratioText = `${safeNum}/${safeDen}`;
    return {
      num: safeNum,
      den: safeDen,
      pct: rawPct,
      pctText,
      ratioText,
      displayText: `${pctText} (${ratioText})`
    };
  }

  function matchesLoteFilter(rawLote, filterLote) {
    const target = String(filterLote || 'Todos').trim();
    if (!target || target === 'Todos') return true;
    const actual = String(rawLote || '').trim();
    if (target === SIN_LOTE_TOKEN) {
      return actual === '';
    }
    return normalizeSearchText(actual) === normalizeSearchText(target);
  }

  /* ========================================================================
     Análisis Puro de Protocolos IATF
     ======================================================================== */

  function getProtocolExcludedSet(protocolo) {
    const excluded = new Set();
    if (!protocolo || !Array.isArray(protocolo.excluidas)) return excluded;
    protocolo.excluidas.forEach((entry) => {
      if (entry && typeof entry.animal_id === 'string' && entry.animal_id.trim() !== '') {
        excluded.add(entry.animal_id.trim());
      }
    });
    return excluded;
  }

  function toAnimalsMap(animalsOrMap) {
    if (animalsOrMap instanceof Map) {
      return animalsOrMap;
    }
    if (Array.isArray(animalsOrMap)) {
      const map = new Map();
      animalsOrMap.forEach((a) => {
        if (a && a.id) map.set(a.id, a);
      });
      return map;
    }
    return null;
  }

  function getProtocolEligibleFemaleIds(protocolo, animalsById = null, iasByAnimalId = null) {
    if (!protocolo || !Array.isArray(protocolo.hembras_ids)) return [];
    const excluded = getProtocolExcludedSet(protocolo);
    const animalsMap = toAnimalsMap(animalsById);
    const iaMap = iasByAnimalId instanceof Map ? iasByAnimalId : null;
    const seen = new Set();
    const out = [];
    protocolo.hembras_ids.forEach((rawId) => {
      const id = typeof rawId === 'string' ? rawId.trim() : '';
      if (!id || seen.has(id) || excluded.has(id)) return;
      if (animalsMap) {
        const hasIa = Boolean(iaMap && iaMap.has(id));
        if (!hasIa) {
          const animal = animalsMap.get(id) || null;
          if (!isActiveAnimal(animal)) return;
        }
      }
      seen.add(id);
      out.push(id);
    });
    return out;
  }

  function getProtocolIAsMap(protocoloId, reproRecords) {
    const map = new Map();
    const targetId = typeof protocoloId === 'string' ? protocoloId.trim() : '';
    if (!targetId || !Array.isArray(reproRecords)) return map;
    const matched = reproRecords
      .filter((r) => (
        r &&
        r.deleted !== true &&
        r.tipo === TIPOS.IA &&
        typeof r.protocolo_iatf_id === 'string' &&
        r.protocolo_iatf_id.trim() === targetId &&
        typeof r.animal_id === 'string' &&
        r.animal_id.trim() !== ''
      ))
      .slice()
      .sort(compareEventsAsc);

    matched.forEach((iaRec) => {
      map.set(iaRec.animal_id.trim(), iaRec);
    });
    return map;
  }

  function formatRelativeStepStatus(daysUntil, isDone) {
    if (isDone) {
      return { code: 'done', label: 'Completado', bucket: 'done' };
    }
    if (daysUntil === null || !Number.isFinite(daysUntil)) {
      return { code: 'upcoming', label: 'Programado', bucket: 'upcoming' };
    }
    if (daysUntil < 0) {
      return { code: 'overdue', label: `Atrasado ${Math.abs(daysUntil)} d`, bucket: 'overdue' };
    }
    if (daysUntil === 0) {
      return { code: 'today', label: 'Hoy', bucket: 'today' };
    }
    return { code: 'upcoming', label: `En ${daysUntil} d`, bucket: 'upcoming' };
  }

  function analyzeIatfProtocol(protocolo, reproRecords, todayISO, animalsById = null) {
    const today = (typeof todayISO === 'string' && parseLocalDateParts(todayISO))
      ? todayISO.trim()
      : getTodayLocalISO();
    const excludedIds = getProtocolExcludedSet(protocolo);
    const iasByAnimalId = getProtocolIAsMap(protocolo && protocolo.id, reproRecords);
    const eligibleIds = getProtocolEligibleFemaleIds(protocolo, animalsById, iasByAnimalId);
    const eligibleSet = new Set(eligibleIds);
    const rawPasos = (protocolo && Array.isArray(protocolo.pasos)) ? protocolo.pasos : [];
    const baseFecha = (protocolo && typeof protocolo.fecha === 'string' && parseLocalDateParts(protocolo.fecha))
      ? protocolo.fecha.trim()
      : '';

    let iatfStep = null;
    const stepsMeta = rawPasos.map((step, index) => {
      const dia = Number.isFinite(Number(step && step.dia)) ? Math.trunc(Number(step.dia)) : 0;
      const esIatf = Boolean(step && step.es_iatf === true);
      const scheduledDate = baseFecha ? addCalendarDays(baseFecha, dia) : '';
      const daysUntil = scheduledDate ? diffCalendarDays(today, scheduledDate) : null;

      let doneIds = [];
      if (esIatf) {
        eligibleIds.forEach((aid) => {
          if (iasByAnimalId.has(aid)) doneIds.push(aid);
        });
      } else {
        const appliedRaw = (step && Array.isArray(step.hembras_aplicadas_ids))
          ? step.hembras_aplicadas_ids
          : [];
        const seenDone = new Set();
        appliedRaw.forEach((rawId) => {
          const id = typeof rawId === 'string' ? rawId.trim() : '';
          if (id && eligibleSet.has(id) && !seenDone.has(id)) {
            seenDone.add(id);
            doneIds.push(id);
          }
        });
      }

      const totalCount = eligibleIds.length;
      const doneCount = doneIds.length;
      const pendingCount = Math.max(0, totalCount - doneCount);
      const isDone = totalCount > 0
        ? doneCount >= totalCount
        : Boolean(step && step.ejecutado_fecha);
      const st = formatRelativeStepStatus(daysUntil, isDone);

      const meta = {
        index,
        dia,
        titulo: String((step && step.titulo) || (esIatf ? 'IATF' : `Paso D${dia}`)).trim(),
        detalle: String((step && step.detalle) || '').trim(),
        es_iatf: esIatf,
        ejecutado_fecha: (step && typeof step.ejecutado_fecha === 'string' && parseLocalDateParts(step.ejecutado_fecha))
          ? step.ejecutado_fecha.trim()
          : null,
        scheduledDate,
        daysUntil,
        doneIds,
        doneCount,
        pendingCount,
        totalCount,
        isDone,
        statusCode: st.code,
        statusLabel: st.label,
        bucket: st.bucket
      };
      if (esIatf && !iatfStep) {
        iatfStep = meta;
      }
      return meta;
    });

    const nextStep = stepsMeta.find((s) => !s.isDone && s.pendingCount > 0) || null;
    const totalInseminated = iatfStep ? iatfStep.doneCount : iasByAnimalId.size;

    return {
      eligibleIds,
      excludedIds,
      iasByAnimalId,
      totalIAsProtocolo: iasByAnimalId.size,
      stepsMeta,
      nextStep,
      iatfStep,
      totalEligible: eligibleIds.length,
      totalExcluded: excludedIds.size,
      totalInseminated
    };
  }

  /* ========================================================================
     Agenda Reproductiva Unificada (compartida por Reproducción > Agenda e Inicio)
     ======================================================================== */

  function normalizeReproConfigSafe(reproConfig) {
    if (global.CG_DB && typeof global.CG_DB.normalizeReproConfig === 'function') {
      return global.CG_DB.normalizeReproConfig(reproConfig);
    }
    const src = reproConfig && typeof reproConfig === 'object' ? reproConfig : {};
    return {
      nitrogeno_min_cm: Number.isFinite(Number(src.nitrogeno_min_cm)) ? Number(src.nitrogeno_min_cm) : 15,
      nitrogeno_dias_medicion: Number.isFinite(Number(src.nitrogeno_dias_medicion)) ? Math.trunc(Number(src.nitrogeno_dias_medicion)) : 7,
      nitrogeno_tasa_default_cm_dia: Number.isFinite(Number(src.nitrogeno_tasa_default_cm_dia)) ? Number(src.nitrogeno_tasa_default_cm_dia) : 0.35,
      stock_bajo_umbral: Number.isFinite(Number(src.stock_bajo_umbral)) ? Math.trunc(Number(src.stock_bajo_umbral)) : 5,
      dias_puerperio_min: Number.isFinite(Number(src.dias_puerperio_min)) ? Math.trunc(Number(src.dias_puerperio_min)) : 40,
      dias_diagnostico_eco: Number.isFinite(Number(src.dias_diagnostico_eco)) ? Math.trunc(Number(src.dias_diagnostico_eco)) : 30,
      dias_diagnostico_palp: Number.isFinite(Number(src.dias_diagnostico_palp)) ? Math.trunc(Number(src.dias_diagnostico_palp)) : 45,
      dias_gestacion_default: Number.isFinite(Number(src.dias_gestacion_default)) ? Math.trunc(Number(src.dias_gestacion_default)) : 289
    };
  }

  function buildUnifiedReproAgenda(ctx) {
    const input = ctx && typeof ctx === 'object' ? ctx : {};
    const cfg = normalizeReproConfigSafe(input.reproConfig);
    const today = (typeof input.todayISO === 'string' && parseLocalDateParts(input.todayISO))
      ? input.todayISO.trim()
      : getTodayLocalISO();
    const nowFranja = (String(input.nowFranja || '').toUpperCase() === 'PM' || String(input.nowFranja || '').toUpperCase() === 'AM')
      ? String(input.nowFranja).toUpperCase()
      : getCurrentLocalFranja();
    const animals = Array.isArray(input.animals) ? input.animals : [];
    const reproRecords = Array.isArray(input.reproRecords)
      ? input.reproRecords.filter((r) => r && r.deleted !== true)
      : [];
    const deriveFn = typeof input.deriveFemaleReproState === 'function'
      ? input.deriveFemaleReproState
      : null;
    const termoApi = input.TERMO || global.CG_TERMO || null;

    const activeFemales = animals
      .filter((a) => isActiveAnimal(a) && isFemale(a))
      .slice()
      .sort((a, b) => String(a.chapeta || '').localeCompare(String(b.chapeta || ''), 'es-CO', { numeric: true, sensitivity: 'base' }));

    const iatfItems = [];
    const partoItems = [];
    const ampmItems = [];
    const retornoItems = [];
    const diagItems = [];
    const termoAlerts = [];

    const animalsById = toAnimalsMap(animals) || new Map();

    // 1. Pasos de protocolos IATF activos (atrasados, hoy o próximos 3 días)
    reproRecords.forEach((rec) => {
      if (!rec || rec.tipo !== TIPOS.PROTOCOLO_IATF || rec.estado !== 'activo') return;
      const analysis = analyzeIatfProtocol(rec, reproRecords, today, animalsById);
      analysis.stepsMeta.forEach((step) => {
        if (step.isDone || step.pendingCount <= 0) return;
        if (step.daysUntil === null || step.daysUntil > 3) return;
        iatfItems.push({
          protocolo: rec,
          protocoloId: rec.id,
          stepIndex: step.index,
          dia: step.dia,
          titulo: step.titulo,
          esIatf: step.es_iatf,
          scheduledDate: step.scheduledDate,
          daysUntil: step.daysUntil,
          doneCount: step.doneCount,
          totalCount: step.totalCount,
          pendingCount: step.pendingCount,
          statusCode: step.statusCode,
          statusLabel: step.statusLabel,
          bucket: step.bucket
        });
      });
    });

    iatfItems.sort((a, b) => {
      if (a.daysUntil !== b.daysUntil) return a.daysUntil - b.daysUntil;
      return String(a.protocolo.nombre || '').localeCompare(String(b.protocolo.nombre || ''), 'es-CO');
    });

    // 2. Evaluación por hembra activa: partos <= 15 d, celos AM/PM, retornos 18-24 d, diagnósticos
    if (deriveFn) {
      activeFemales.forEach((f) => {
        const derived = deriveFn(f.id, reproRecords, cfg, today, nowFranja);
        if (!derived) return;

        if (derived.estado === 'prenada' && derived.diasFaltantesParto !== null && derived.diasFaltantesParto <= 15) {
          partoItems.push({
            animal: f,
            fpp: derived.fppEstimada,
            fppMin: derived.fppMin,
            fppMax: derived.fppMax,
            diasFaltantes: derived.diasFaltantesParto,
            bucket: derived.diasFaltantesParto < 0 ? 'overdue' : (derived.diasFaltantesParto === 0 ? 'today' : 'upcoming')
          });
        }

        if (derived.estado === 'en_celo' && derived.celoAbierto && derived.ventanaAmPm) {
          ampmItems.push({
            animal: f,
            celo: derived.celoAbierto,
            ventana: derived.ventanaAmPm
          });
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
            estadoLabel: derived.estadoLabel,
            tieneDudosaPendiente: Boolean(derived.tieneDudosaPendiente)
          });
        }
      });
    }

    partoItems.sort((a, b) => a.diasFaltantes - b.diasFaltantes);
    ampmItems.sort((a, b) => {
      const rank = { vencida: 0, activa: 1, proxima: 2 };
      const ra = Object.prototype.hasOwnProperty.call(rank, a.ventana.status) ? rank[a.ventana.status] : 2;
      const rb = Object.prototype.hasOwnProperty.call(rank, b.ventana.status) ? rank[b.ventana.status] : 2;
      if (ra !== rb) return ra - rb;
      return String(a.ventana.targetFecha).localeCompare(String(b.ventana.targetFecha));
    });
    retornoItems.sort((a, b) => {
      if (a.esDia21 !== b.esDia21) return a.esDia21 ? -1 : 1;
      return Math.abs(a.dias - 21) - Math.abs(b.dias - 21);
    });
    diagItems.sort((a, b) => {
      const aDud = a.ref && a.ref.source === 'dudosa' ? 0 : 1;
      const bDud = b.ref && b.ref.source === 'dudosa' ? 0 : 1;
      if (aDud !== bDud) return aDud - bDud;
      return (b.ref ? b.ref.days : 0) - (a.ref ? a.ref.days : 0);
    });

    // 3. Alertas activas del termo (solo si hay stock bajo <= umbral o alerta de nitrógeno/vacío)
    const stockUmbral = Number.isFinite(Number(cfg.stock_bajo_umbral)) ? Math.trunc(Number(cfg.stock_bajo_umbral)) : 5;
    if (termoApi && typeof termoApi.analyzeNitrogeno === 'function') {
      const nitroAnalysis = termoApi.analyzeNitrogeno(
        Array.isArray(input.termoNitrogeno) ? input.termoNitrogeno : [],
        cfg,
        today
      );
      if (nitroAnalysis.vacuumAlarmActive) {
        termoAlerts.push({
          level: 'danger',
          bucket: 'overdue',
          title: 'Posible pérdida de vacío en el termo',
          desc: 'Revise físicamente y registre nueva lectura con regla.'
        });
      }
      if (nitroAnalysis.latest && nitroAnalysis.measuredLowAlert) {
        termoAlerts.push({
          level: 'danger',
          bucket: 'overdue',
          title: 'Nivel de nitrógeno en mínimo o inferior',
          desc: `Última lectura real: ${Number(nitroAnalysis.latest.nivel_cm).toFixed(1)} cm.`
        });
      } else if (nitroAnalysis.latest && nitroAnalysis.estimatedLowWarning) {
        termoAlerts.push({
          level: 'warn',
          bucket: 'today',
          title: 'Nivel estimado bajo el mínimo',
          desc: `Estimado actual: ~${Number(nitroAnalysis.estimatedCm).toFixed(1)} cm. Verifique con regla.`
        });
      }
      if (nitroAnalysis.latest && nitroAnalysis.measurementOverdueWarning) {
        termoAlerts.push({
          level: 'warn',
          bucket: 'overdue',
          title: `Medición de nitrógeno vencida (${nitroAnalysis.daysSinceLast} d)`,
          desc: `Recomendado medir cada ${cfg.nitrogeno_dias_medicion} días.`
        });
      }
    }

    if (termoApi && typeof termoApi.calculateLoteStock === 'function') {
      const lotes = Array.isArray(input.termoLotes) ? input.termoLotes : [];
      const movs = Array.isArray(input.termoMovimientos) ? input.termoMovimientos : [];
      let negativeCount = 0;
      let emptyCount = 0;
      let lowCount = 0;
      lotes.forEach((l) => {
        if (!l || l.deleted === true) return;
        const s = termoApi.calculateLoteStock(l, movs);
        if (s < 0) negativeCount += 1;
        else if (s === 0) emptyCount += 1;
        else if (s <= stockUmbral) lowCount += 1;
      });
      if (negativeCount > 0) {
        termoAlerts.push({
          level: 'danger',
          bucket: 'overdue',
          title: `${negativeCount} lote(s) con stock negativo`,
          desc: 'Verifique físicamente la canastilla en Termo.'
        });
      }
      if (lowCount > 0) {
        termoAlerts.push({
          level: 'warn',
          bucket: 'today',
          title: `${lowCount} lote(s) con stock bajo`,
          desc: `Igual o menor a ${stockUmbral} pajillas.`
        });
      }
      if (emptyCount > 0) {
        termoAlerts.push({
          level: 'warn',
          bucket: 'today',
          title: `${emptyCount} lote(s) agotado(s)`,
          desc: 'Sin pajillas disponibles.'
        });
      }
    }

    // 4. Lista unificada priorizada: atrasados > hoy > próximos
    const items = [];

    iatfItems.forEach((it) => {
      const sev = it.bucket === 'overdue' ? 'danger' : (it.bucket === 'today' ? 'warn' : 'info');
      const pillClass = it.bucket === 'overdue'
        ? 'repro-pill--danger'
        : (it.bucket === 'today' ? 'repro-pill--warn' : 'repro-pill--info');
      items.push({
        id: `iatf-${it.protocoloId}-${it.stepIndex}`,
        category: 'iatf',
        bucket: it.bucket,
        bucketLabel: it.bucket === 'overdue' ? 'Atrasado' : (it.bucket === 'today' ? 'Hoy' : 'Próximo'),
        severity: sev,
        daysOffset: it.daysUntil,
        title: `IATF D${it.dia}: ${it.protocolo.nombre || 'Protocolo'}`,
        subtitle: `${it.titulo} · ${it.doneCount}/${it.totalCount} hechas · ${formatDateShort(it.scheduledDate)}`,
        pillText: it.statusLabel,
        pillClass,
        target: {
          kind: 'iatf_step',
          protocoloId: it.protocoloId,
          stepIndex: it.stepIndex
        }
      });
    });

    partoItems.forEach((it) => {
      const bucket = it.bucket;
      const sev = bucket === 'overdue' ? 'danger' : (bucket === 'today' || it.diasFaltantes <= 3 ? 'warn' : 'info');
      const pillText = bucket === 'overdue'
        ? `Vencido ${Math.abs(it.diasFaltantes)} d`
        : (bucket === 'today' ? 'Hoy' : `En ${it.diasFaltantes} d`);
      const pillClass = bucket === 'overdue'
        ? 'repro-pill--danger'
        : (bucket === 'today' || it.diasFaltantes <= 3 ? 'repro-pill--warn' : 'repro-pill--ok');
      items.push({
        id: `parto-${it.animal.id}`,
        category: 'parto',
        bucket,
        bucketLabel: bucket === 'overdue' ? 'Atrasado' : (bucket === 'today' ? 'Hoy' : 'Próximo'),
        severity: sev,
        daysOffset: it.diasFaltantes,
        title: `Parto: ${formatAnimalLabel(it.animal)}`,
        subtitle: `FPP ${formatDateDisplay(it.fpp)}${it.animal.lote ? ` · ${it.animal.lote}` : ''}`,
        pillText,
        pillClass,
        target: {
          kind: 'parto',
          animalId: it.animal.id
        }
      });
    });

    ampmItems.forEach((it) => {
      const st = it.ventana.status;
      const bucket = st === 'vencida' ? 'overdue' : (st === 'activa' ? 'today' : 'upcoming');
      const daysDiff = diffCalendarDays(today, it.ventana.targetFecha);
      const sev = bucket === 'overdue' ? 'danger' : (bucket === 'today' ? 'warn' : 'info');
      const pillText = bucket === 'overdue'
        ? 'IA vencida'
        : (bucket === 'today' ? `Hoy ${it.ventana.targetFranja}` : `${it.ventana.targetFranja} mañana`);
      const pillClass = bucket === 'overdue'
        ? 'repro-pill--danger'
        : (bucket === 'today' ? 'repro-pill--warn' : 'repro-pill--info');
      items.push({
        id: `ampm-${it.animal.id}-${it.celo.id}`,
        category: 'ampm',
        bucket,
        bucketLabel: bucket === 'overdue' ? 'Atrasado' : (bucket === 'today' ? 'Hoy' : 'Próximo'),
        severity: sev,
        daysOffset: daysDiff !== null ? daysDiff : 0,
        title: `Celo AM/PM: ${formatAnimalLabel(it.animal)}`,
        subtitle: `Celo ${it.celo.franja || 'AM'} (${formatDateShort(it.celo.fecha)}) → IA ${it.ventana.label}`,
        pillText,
        pillClass,
        target: {
          kind: 'ia',
          animalId: it.animal.id,
          celoId: it.celo.id
        }
      });
    });

    termoAlerts.forEach((al, idx) => {
      const bucket = al.bucket === 'overdue' ? 'overdue' : 'today';
      items.push({
        id: `termo-${idx}`,
        category: 'termo',
        bucket,
        bucketLabel: bucket === 'overdue' ? 'Atrasado' : 'Hoy',
        severity: al.level === 'danger' ? 'danger' : 'warn',
        daysOffset: bucket === 'overdue' ? -1 : 0,
        title: al.title,
        subtitle: al.desc,
        pillText: 'Termo',
        pillClass: al.level === 'danger' ? 'repro-pill--danger' : 'repro-pill--warn',
        target: { kind: 'termo' }
      });
    });

    retornoItems.forEach((it) => {
      items.push({
        id: `retorno-${it.animal.id}`,
        category: 'retorno',
        bucket: 'today',
        bucketLabel: 'Hoy',
        severity: it.esDia21 ? 'warn' : 'info',
        daysOffset: Math.abs(it.dias - 21),
        title: `Retorno: ${formatAnimalLabel(it.animal)}`,
        subtitle: `Servida el ${formatDateShort(it.ia.fecha)} · ${it.dias} días${it.esDia21 ? ' · Día clave' : ''}`,
        pillText: `Día ${it.dias}`,
        pillClass: it.esDia21 ? 'repro-pill--peak' : 'repro-pill--info',
        target: {
          kind: 'celo',
          animalId: it.animal.id
        }
      });
    });

    diagItems.forEach((it) => {
      const isDud = Boolean(it.tieneDudosaPendiente || (it.ref && it.ref.source === 'dudosa'));
      const badges = [];
      if (isDud) {
        badges.push('Dudosa');
      } else {
        if (it.listaEco) badges.push(`Eco ${cfg.dias_diagnostico_eco}d`);
        if (it.listaPalp) badges.push(`Palp ${cfg.dias_diagnostico_palp}d`);
      }
      const srcTxt = isDud ? 'Re-chequeo' : (it.ref.source === 'repaso' ? 'Repaso' : 'IA');
      items.push({
        id: `diag-${it.animal.id}`,
        category: 'diag',
        bucket: isDud ? 'today' : 'upcoming',
        bucketLabel: isDud ? 'Hoy' : 'Próximo',
        severity: isDud ? 'warn' : 'info',
        daysOffset: isDud ? 0 : -(it.ref ? it.ref.days : 0),
        title: `Diagnóstico: ${formatAnimalLabel(it.animal)}`,
        subtitle: `${srcTxt} ${formatDateShort(it.ref.fecha)} · ${it.ref.days} d · ${badges.join(' / ')}`,
        pillText: isDud ? 'Re-chequear' : 'Diagnosticar',
        pillClass: isDud ? 'repro-pill--warn' : 'repro-pill--ok',
        target: {
          kind: 'diag',
          animalId: it.animal.id
        }
      });
    });

    const bucketRank = { overdue: 0, today: 1, upcoming: 2 };
    const sevRank = { danger: 0, warn: 1, info: 2 };
    items.sort((a, b) => {
      const ba = Object.prototype.hasOwnProperty.call(bucketRank, a.bucket) ? bucketRank[a.bucket] : 2;
      const bb = Object.prototype.hasOwnProperty.call(bucketRank, b.bucket) ? bucketRank[b.bucket] : 2;
      if (ba !== bb) return ba - bb;
      const sa = Object.prototype.hasOwnProperty.call(sevRank, a.severity) ? sevRank[a.severity] : 2;
      const sb = Object.prototype.hasOwnProperty.call(sevRank, b.severity) ? sevRank[b.severity] : 2;
      if (sa !== sb) return sa - sb;
      if (a.daysOffset !== b.daysOffset) return a.daysOffset - b.daysOffset;
      return String(a.title || '').localeCompare(String(b.title || ''), 'es-CO');
    });

    const overdueCount = items.filter((i) => i.bucket === 'overdue').length;
    const todayCount = items.filter((i) => i.bucket === 'today').length;
    const upcomingCount = items.filter((i) => i.bucket === 'upcoming').length;

    return {
      iatfItems,
      partoItems,
      ampmItems,
      retornoItems,
      diagItems,
      termoAlerts,
      items,
      totalPending: items.length,
      overdueCount,
      todayCount,
      upcomingCount
    };
  }

  /* ========================================================================
     Cálculo Puro de KPIs Reproductivos
     ======================================================================== */

  function isDateInPeriod(dateISO, periodo, todayISO) {
    if (!parseLocalDateParts(dateISO)) return false;
    if (periodo === 'all') return true;
    if (dateISO > todayISO) return false;
    const days = periodo === '365d' ? 365 : 90;
    const minDate = addCalendarDays(todayISO, -days);
    return dateISO >= minDate;
  }

  function groupEventsByAnimal(reproRecords) {
    const map = new Map();
    reproRecords.forEach((rec) => {
      if (!rec || rec.deleted === true) return;
      if (rec.tipo === TIPOS.PROTOCOLO_IATF) return;
      if (rec.tipo === TIPOS.REPASO) {
        if (Array.isArray(rec.hembras_expuestas_ids)) {
          rec.hembras_expuestas_ids.forEach((aid) => {
            if (!aid) return;
            if (!map.has(aid)) map.set(aid, []);
            map.get(aid).push(rec);
          });
        }
        return;
      }
      if (!rec.animal_id) return;
      if (!map.has(rec.animal_id)) map.set(rec.animal_id, []);
      map.get(rec.animal_id).push(rec);
    });
    map.forEach((list) => list.sort(compareEventsAsc));
    return map;
  }

  function evaluateIAOutcome(iaRec, femaleEvents) {
    if (!iaRec || !Array.isArray(femaleEvents)) return 'pendiente';
    const iaIdx = femaleEvents.findIndex((e) => e && e.id === iaRec.id);
    if (iaIdx < 0) return 'pendiente';

    const iaFecha = String(iaRec.fecha || '').trim();
    const afterEvents = femaleEvents.slice(iaIdx + 1);
    let sawIntermediateCeloOrIa = false;

    for (let i = 0; i < afterEvents.length; i += 1) {
      const ev = afterEvents[i];
      if (!ev || ev.deleted === true) continue;

      if (ev.tipo === TIPOS.DIAGNOSTICO) {
        const res = normalizeDiagResult(ev.resultado);
        if (res === 'dudosa') {
          // Un diagnóstico dudoso no cierra la IA previa
          continue;
        }
        if (res === 'prenada') {
          if (ev.servicio_id) {
            return ev.servicio_id === iaRec.id ? 'prenada' : 'vacia';
          }
          // Registro antiguo sin servicio_id
          if (sawIntermediateCeloOrIa) {
            return 'vacia';
          }
          const daysDiff = diffCalendarDays(iaFecha, ev.fecha);
          if (daysDiff === null || daysDiff < 0 || daysDiff > 320) {
            return 'vacia';
          }
          if (ev.dias_gestacion !== null && ev.dias_gestacion !== '' && typeof ev.dias_gestacion !== 'undefined') {
            const gestDays = Number(ev.dias_gestacion);
            if (Number.isFinite(gestDays) && gestDays >= 1 && gestDays <= 320) {
              const estConc = addCalendarDays(ev.fecha, -Math.trunc(gestDays));
              const delta = diffCalendarDays(iaFecha, estConc);
              if (delta !== null && Math.abs(delta) > 15) {
                return 'vacia';
              }
            }
          }
          return 'prenada';
        }
        if (res === 'vacia') {
          return 'vacia';
        }
        continue;
      }

      if (ev.tipo === TIPOS.PARTO) {
        const pat = ev.paternidad_resuelta && typeof ev.paternidad_resuelta === 'object'
          ? ev.paternidad_resuelta
          : null;
        if (pat && pat.servicio_id) {
          return pat.servicio_id === iaRec.id ? 'prenada' : 'vacia';
        }
        const daysToParto = diffCalendarDays(iaFecha, ev.fecha);
        if (!sawIntermediateCeloOrIa && daysToParto !== null && daysToParto >= 250 && daysToParto <= 320) {
          return 'prenada';
        }
        if (daysToParto !== null && daysToParto > 320) {
          return 'vacia';
        }
        return 'vacia';
      }

      if (ev.tipo === TIPOS.ABORTO) {
        // Un aborto corta el ciclo; sin diagnóstico definitivo previo queda pendiente
        return 'pendiente';
      }

      if (ev.tipo === TIPOS.IA) {
        sawIntermediateCeloOrIa = true;
        continue;
      }

      if (ev.tipo === TIPOS.CELO) {
        if (!(iaRec.celo_id && iaRec.celo_id === ev.id)) {
          sawIntermediateCeloOrIa = true;
        }
      }
    }

    return 'pendiente';
  }

  function countCycleIAsUpTo(iaRec, femaleEvents) {
    if (!iaRec || !Array.isArray(femaleEvents)) return 1;
    const iaIdx = femaleEvents.findIndex((e) => e && e.id === iaRec.id);
    if (iaIdx < 0) return 1;
    let lastResetIdx = -1;
    for (let i = iaIdx - 1; i >= 0; i -= 1) {
      const ev = femaleEvents[i];
      if (ev && (ev.tipo === TIPOS.PARTO || ev.tipo === TIPOS.ABORTO)) {
        lastResetIdx = i;
        break;
      }
    }
    let count = 0;
    for (let i = lastResetIdx + 1; i <= iaIdx; i += 1) {
      if (femaleEvents[i] && femaleEvents[i].tipo === TIPOS.IA) {
        count += 1;
      }
    }
    return count > 0 ? count : 1;
  }

  function buildBullGroupKey(iaRec) {
    const code = normalizeIdentityToken(iaRec && iaRec.toro_codigo ? iaRec.toro_codigo : '');
    const name = normalizeIdentityToken(iaRec && iaRec.toro_nombre ? iaRec.toro_nombre : '');
    if (code || name) {
      return `bull:${code}|${name}`;
    }
    const loteId = String((iaRec && iaRec.lote_pajilla_id) || '').trim();
    if (loteId) {
      return `lote:${loteId}`;
    }
    return 'sin_toro';
  }

  function formatBullDisplayLabel(iaRec) {
    const name = String((iaRec && iaRec.toro_nombre) || '').trim();
    const code = String((iaRec && iaRec.toro_codigo) || '').trim();
    if (name && code) {
      return normalizeIdentityToken(name) === normalizeIdentityToken(code)
        ? name
        : `${name} (${code})`;
    }
    return name || code || 'Toro sin nombre';
  }

  function computeReproKPIs(ctx) {
    const input = ctx && typeof ctx === 'object' ? ctx : {};
    const periodo = (input.periodo === '365d' || input.periodo === 'all') ? input.periodo : '90d';
    const loteFilter = String(input.lote || 'Todos').trim() || 'Todos';
    const cfg = normalizeReproConfigSafe(input.reproConfig);
    const today = (typeof input.todayISO === 'string' && parseLocalDateParts(input.todayISO))
      ? input.todayISO.trim()
      : getTodayLocalISO();
    const animals = Array.isArray(input.animals) ? input.animals : [];
    const animalsById = new Map();
    animals.forEach((a) => {
      if (a && a.id && a.deleted !== true) animalsById.set(a.id, a);
    });
    const reproRecords = Array.isArray(input.reproRecords)
      ? input.reproRecords.filter((r) => r && r.deleted !== true)
      : [];
    const deriveFn = typeof input.deriveFemaleReproState === 'function'
      ? input.deriveFemaleReproState
      : null;

    const eventsByAnimal = groupEventsByAnimal(reproRecords);

    // 1. Foto actual de hembras reproductivas activas (Vaca, Novilla)
    const reproFemales = animals.filter((a) => isReproductiveFemale(a) && matchesLoteFilter(a.lote, loteFilter));
    let cPrenadas = 0;
    let cDudosas = 0;
    let cServidasRepaso = 0;
    let cVacias = 0;

    if (deriveFn) {
      reproFemales.forEach((f) => {
        const derived = deriveFn(f.id, reproRecords, cfg, today);
        if (!derived) {
          cVacias += 1;
          return;
        }
        if (derived.estado === 'prenada') {
          cPrenadas += 1;
        } else if (derived.tieneDudosaPendiente) {
          // Dudosas se muestran aparte y NUNCA se suman como preñadas
          cDudosas += 1;
        } else if (derived.estado === 'servida' || derived.estado === 'en_repaso') {
          cServidasRepaso += 1;
        } else {
          cVacias += 1;
        }
      });
    } else {
      cVacias = reproFemales.length;
    }

    const totalFoto = reproFemales.length;
    const fotoActual = {
      total: totalFoto,
      prenadas: safeRate(cPrenadas, totalFoto),
      servidasEnRepaso: safeRate(cServidasRepaso, totalFoto),
      vacias: safeRate(cVacias, totalFoto),
      dudosas: safeRate(cDudosas, totalFoto)
    };

    // Filtrar IAs del periodo (y lote del animal si aplica)
    const periodIAs = reproRecords.filter((r) => {
      if (r.tipo !== TIPOS.IA) return false;
      if (!isDateInPeriod(r.fecha, periodo, today)) return false;
      const animal = animalsById.get(r.animal_id);
      if (!animal) return false;
      if (loteFilter !== 'Todos' && !matchesLoteFilter(animal.lote, loteFilter)) return false;
      return true;
    });

    // Evaluar desenlace de cada IA del periodo
    let iaPrenadas = 0;
    let iaVacias = 0;
    let iaPendientes = 0;
    let totalServiciosConcepcion = 0;
    let totalConcepciones = 0;
    const bullMap = new Map();
    const iasByProtocolInPeriod = new Map();

    periodIAs.forEach((iaRec) => {
      const fEvents = eventsByAnimal.get(iaRec.animal_id) || [];
      const outcome = evaluateIAOutcome(iaRec, fEvents);
      if (outcome === 'prenada') {
        iaPrenadas += 1;
        totalConcepciones += 1;
        totalServiciosConcepcion += countCycleIAsUpTo(iaRec, fEvents);
      } else if (outcome === 'vacia') {
        iaVacias += 1;
      } else {
        iaPendientes += 1;
      }

      // Agrupar por toro
      const bullKey = buildBullGroupKey(iaRec);
      if (!bullMap.has(bullKey)) {
        bullMap.set(bullKey, {
          key: bullKey,
          toro: formatBullDisplayLabel(iaRec),
          ias: 0,
          evaluadas: 0,
          prenadas: 0
        });
      }
      const bEntry = bullMap.get(bullKey);
      bEntry.ias += 1;
      if (outcome === 'prenada' || outcome === 'vacia') {
        bEntry.evaluadas += 1;
        if (outcome === 'prenada') bEntry.prenadas += 1;
      }

      // Agrupar por protocolo IATF
      const protoId = (typeof iaRec.protocolo_iatf_id === 'string' && iaRec.protocolo_iatf_id.trim() !== '')
        ? iaRec.protocolo_iatf_id.trim()
        : '';
      if (protoId) {
        if (!iasByProtocolInPeriod.has(protoId)) {
          iasByProtocolInPeriod.set(protoId, { inseminadas: 0, evaluadas: 0, prenadas: 0, pendientes: 0 });
        }
        const pEntry = iasByProtocolInPeriod.get(protoId);
        pEntry.inseminadas += 1;
        if (outcome === 'prenada') {
          pEntry.evaluadas += 1;
          pEntry.prenadas += 1;
        } else if (outcome === 'vacia') {
          pEntry.evaluadas += 1;
        } else {
          pEntry.pendientes += 1;
        }
      }
    });

    const iaEvaluadas = iaPrenadas + iaVacias;
    const tasaPrenezIA = {
      totalIAs: periodIAs.length,
      evaluadas: iaEvaluadas,
      prenadas: iaPrenadas,
      vacias: iaVacias,
      pendientes: iaPendientes,
      tasa: safeRate(iaPrenadas, iaEvaluadas)
    };

    // 3. Rendimiento por protocolo IATF (solo protocolos con IAs en el periodo)
    const porProtocoloIATF = [];
    reproRecords.forEach((rec) => {
      if (!rec || rec.tipo !== TIPOS.PROTOCOLO_IATF) return;
      const stats = iasByProtocolInPeriod.get(rec.id);
      if (!stats || stats.inseminadas <= 0) return;
      const excludedIds = getProtocolExcludedSet(rec);
      let excluidas = 0;
      if (loteFilter === 'Todos') {
        excluidas = excludedIds.size;
      } else {
        excludedIds.forEach((aid) => {
          const animal = animalsById.get(aid);
          if (!animal) return;
          if (matchesLoteFilter(animal.lote, loteFilter)) {
            excluidas += 1;
          }
        });
      }
      porProtocoloIATF.push({
        id: rec.id,
        nombre: String(rec.nombre || 'Protocolo IATF').trim(),
        lote: String(rec.lote || '').trim(),
        fecha: String(rec.fecha || '').trim(),
        estado: String(rec.estado || 'activo').trim(),
        inseminadas: stats.inseminadas,
        evaluadas: stats.evaluadas,
        prenadas: stats.prenadas,
        tasa: safeRate(stats.prenadas, stats.evaluadas),
        pendientes: stats.pendientes,
        excluidas
      });
    });
    porProtocoloIATF.sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));

    // 4. Rendimiento por toro ordenado por evaluadas desc, luego IAs desc
    const porToro = Array.from(bullMap.values())
      .map((b) => ({
        key: b.key,
        toro: b.toro,
        ias: b.ias,
        evaluadas: b.evaluadas,
        prenadas: b.prenadas,
        tasa: safeRate(b.prenadas, b.evaluadas),
        smallSample: b.evaluadas > 0 && b.evaluadas < 5
      }))
      .sort((a, b) => {
        if (b.evaluadas !== a.evaluadas) return b.evaluadas - a.evaluadas;
        if (b.ias !== a.ias) return b.ias - a.ias;
        return String(a.toro).localeCompare(String(b.toro), 'es-CO');
      });

    // 5. Servicios por concepción (S/C)
    const avgSC = totalConcepciones > 0
      ? Math.round((totalServiciosConcepcion / totalConcepciones) * 100) / 100
      : null;
    const serviciosPorConcepcion = {
      totalServicios: totalServiciosConcepcion,
      concepciones: totalConcepciones,
      avg: avgSC,
      avgText: avgSC !== null ? avgSC.toFixed(2) : 'Sin datos',
      ratioText: `${totalServiciosConcepcion}/${totalConcepciones}`
    };

    // 6. Partos y abortos en el periodo
    let totalPartos = 0;
    let viva = 0;
    let muerta = 0;
    let mellizos = 0;
    let sinDetalle = 0;
    let totalAbortos = 0;

    reproRecords.forEach((rec) => {
      if (rec.tipo !== TIPOS.PARTO && rec.tipo !== TIPOS.ABORTO) return;
      if (!isDateInPeriod(rec.fecha, periodo, today)) return;
      const animal = animalsById.get(rec.animal_id);
      if (!animal) return;
      if (loteFilter !== 'Todos' && !matchesLoteFilter(animal.lote, loteFilter)) return;
      if (rec.tipo === TIPOS.ABORTO) {
        totalAbortos += 1;
        return;
      }
      totalPartos += 1;
      const res = typeof rec.resultado === 'string' ? rec.resultado.trim() : '';
      if (res === 'viva') viva += 1;
      else if (res === 'muerta') muerta += 1;
      else if (res === 'mellizos') mellizos += 1;
      else sinDetalle += 1;
    });

    const partosYAbortos = {
      totalPartos,
      viva,
      muerta,
      mellizos,
      sinDetalle,
      totalAbortos
    };

    return {
      periodo,
      lote: loteFilter,
      today,
      fotoActual,
      tasaPrenezIA,
      porProtocoloIATF,
      porToro,
      serviciosPorConcepcion,
      partosYAbortos
    };
  }

  global.CG_REPRO_ANALYTICS = Object.freeze({
    REPRODUCTIVE_FEMALE_CATEGORIES,
    IATF_PRESETS,
    IATF_EXCLUSION_MOTIVOS,
    SIN_LOTE_TOKEN,
    normalizeSearchText,
    normalizeIdentityToken,
    normalizeDiagResult,
    getTodayLocalISO,
    getCurrentLocalFranja,
    parseLocalDateParts,
    diffCalendarDays,
    addCalendarDays,
    formatDateDisplay,
    formatDateShort,
    compareEventsAsc,
    isActiveAnimal,
    isFemale,
    isReproductiveFemale,
    formatAnimalLabel,
    safeRate,
    matchesLoteFilter,
    getProtocolExcludedSet,
    getProtocolEligibleFemaleIds,
    getProtocolIAsMap,
    analyzeIatfProtocol,
    buildUnifiedReproAgenda,
    evaluateIAOutcome,
    computeReproKPIs
  });
})(typeof window !== 'undefined' ? window : globalThis);
