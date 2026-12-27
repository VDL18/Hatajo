/**
 * Hatajo (Control Ganadero) — Módulo Informes (100 % solo lectura y offline)
 * Sub-pestañas: Censo ICA, Por Lote, Bajas, Incompletos.
 * Exportación CSV (UTF-8 BOM, RFC-4180, protección CSV Injection) e impresión/PDF offline.
 * Cero dependencias externas · ES6+ estándar · Rutas estrictamente relativas · Sin escrituras en IndexedDB.
 */
(function (global) {
  'use strict';

  const DB = global.CG_DB || null;

  /* ========================================================================
     Constantes de Dominio
     ======================================================================== */

  const SUBTABS = Object.freeze([
    { id: 'censo', label: 'Censo ICA', title: 'Censo ICA por edad y sexo', filePrefix: 'hatajo_censo_ica' },
    { id: 'lotes', label: 'Por Lote', title: 'Resumen por lote', filePrefix: 'hatajo_por_lote' },
    { id: 'bajas', label: 'Bajas', title: 'Informe de bajas', filePrefix: 'hatajo_bajas' },
    { id: 'incompletos', label: 'Incompletos', title: 'Animales con datos incompletos', filePrefix: 'hatajo_incompletos' }
  ]);

  const SUBTAB_BY_ID = Object.freeze(
    SUBTABS.reduce((acc, t) => {
      acc[t.id] = t;
      return acc;
    }, {})
  );

  const STANDARD_CATEGORIES = Object.freeze([
    'Vaca',
    'Novilla',
    'Ternera',
    'Ternero',
    'Novillo',
    'Toro'
  ]);

  const VIENTRE_CATEGORIES = Object.freeze(['Vaca', 'Novilla']);
  const STANDARD_BAJA_TYPES = Object.freeze(['Vendido', 'Muerto', 'Descarte']);

  const AGE_ROWS_DEF = Object.freeze([
    { key: 'lt1', label: 'Menores de 1 año', detail: '0 a 11 meses cumplidos' },
    { key: 'y1_2', label: '1 a 2 años', detail: '12 a 23 meses cumplidos' },
    { key: 'y2_3', label: '2 a 3 años', detail: '24 a 35 meses cumplidos' },
    { key: 'gt3', label: 'Mayores de 3 años', detail: '36 meses cumplidos o más' },
    { key: 'sin_fecha', label: 'Sin fecha de nacimiento', detail: 'Vacía, inválida o futura' }
  ]);

  const BAJA_PERIODOS = Object.freeze([
    { id: '90d', label: '90 días' },
    { id: '365d', label: '365 días' },
    { id: 'all', label: 'Todo' }
  ]);

  const INCOMPLETOS_FIELDS = Object.freeze([
    { key: 'sin_fecha', label: 'Sin fecha de nacimiento', shortLabel: 'Sin fecha nac.' },
    { key: 'sin_lote', label: 'Sin lote', shortLabel: 'Sin lote' },
    { key: 'sin_raza', label: 'Sin raza', shortLabel: 'Sin raza' },
    { key: 'sin_madre', label: 'Sin madre', shortLabel: 'Sin madre' },
    { key: 'sin_padre', label: 'Sin padre', shortLabel: 'Sin padre' },
    { key: 'sin_foto', label: 'Sin foto', shortLabel: 'Sin foto' },
    { key: 'sin_hierro', label: 'Sin hierro', shortLabel: 'Sin hierro' }
  ]);

  const INCOMPLETOS_FIELD_BY_KEY = Object.freeze(
    INCOMPLETOS_FIELDS.reduce((acc, f) => {
      acc[f.key] = f;
      return acc;
    }, {})
  );

  const SIN_LOTE_LABEL = 'Sin lote asignado';
  const SIN_CATEGORIA_LABEL = 'Sin categoría';
  const SIN_FECHA_BAJA_LABEL = 'Sin fecha de baja';
  const CSV_DOWNLOAD_REVOKE_DELAY_MS = 5000;
  const PRINT_COOLDOWN_MS = 400;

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
      .replace(/'/g, '&#39;')
  };

  const state = {
    isMounted: false,
    loading: false,
    loadError: '',
    loaded: false,

    // Datos cargados en solo lectura
    animals: [],
    reproRecords: [],
    photoAnimalIds: new Set(),
    fincaNombre: '',
    operadorNombre: '',
    ultimoHierro: '',
    reproConfig: null,
    todayISO: '',
    nowFranja: 'AM',

    // Navegación interna y filtros (sin pushState)
    activeSubtab: 'censo',
    bajasPeriodo: '90d',
    bajasTipo: 'Todos',
    incompletosChip: 'todos',

    // Protección contra doble toque en exportación/compartir/impresión
    isExporting: false,
    isPrinting: false
  };

  let loadSeq = 0;
  let printCooldownTimer = null;
  let boundOutlet = null;
  let boundClickHandler = null;
  let boundChangeHandler = null;

  /* ========================================================================
     Utilidades Puras (Fechas Locales, Texto y Ordenamiento)
     ======================================================================== */

  function esc(val) {
    return host.escapeHTML(val);
  }

  function normalizeText(str) {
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
    if (!parts) return isoDate ? String(isoDate).trim() : '';
    const dt = new Date(parts.y, parts.m - 1, parts.d);
    return dt.toLocaleDateString('es-CO', {
      year: 'numeric',
      month: 'short',
      day: '2-digit'
    });
  }

  /**
   * Calcula meses cumplidos reales por calendario local (nunca dividiendo días por 365.25).
   * Clasifica fechas vacías, inválidas o futuras sin inventar edades.
   */
  function calculateCompletedMonthsLocal(fechaNacimiento, todayISO) {
    const raw = typeof fechaNacimiento === 'string' ? fechaNacimiento.trim() : '';
    if (!raw) {
      return { status: 'missing', months: null };
    }
    const birth = parseLocalDateParts(raw);
    if (!birth) {
      return { status: 'invalid', months: null };
    }
    const todayStr = (typeof todayISO === 'string' && parseLocalDateParts(todayISO))
      ? todayISO.trim()
      : getTodayLocalISO();
    if (raw > todayStr) {
      return { status: 'future', months: null };
    }
    const today = parseLocalDateParts(todayStr);
    let months = (today.y - birth.y) * 12 + (today.m - birth.m);
    if (today.d < birth.d) {
      months -= 1;
    }
    return { status: 'ok', months: Math.max(0, months) };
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

  function getAnimalEstado(animal) {
    if (!animal) return '';
    const raw = typeof animal.estado === 'string' ? animal.estado.trim() : '';
    return raw || 'Activo';
  }

  function isActiveAnimal(animal) {
    return Boolean(animal && animal.deleted !== true && getAnimalEstado(animal) === 'Activo');
  }

  function isOperationalBaja(animal) {
    return Boolean(animal && animal.deleted !== true && getAnimalEstado(animal) !== 'Activo');
  }

  function normalizeSexBucket(sexo) {
    const clean = typeof sexo === 'string' ? sexo.trim() : '';
    if (clean === 'Hembra') return 'hembras';
    if (clean === 'Macho') return 'machos';
    return 'sin_definir';
  }

  function isVientre(animal) {
    if (!animal) return false;
    const sexo = typeof animal.sexo === 'string' ? animal.sexo.trim() : '';
    const cat = typeof animal.categoria === 'string' ? animal.categoria.trim() : '';
    return sexo === 'Hembra' && VIENTRE_CATEGORIES.includes(cat);
  }

  function getEstadoBadgeClass(estado) {
    if (estado === 'Vendido') return 'estado-badge estado-badge--vendido';
    if (estado === 'Muerto') return 'estado-badge estado-badge--muerto';
    if (estado === 'Descarte') return 'estado-badge estado-badge--descarte';
    return 'estado-badge estado-badge--activo';
  }

  function resolveReproDeriver() {
    if (global.CG_REPRODUCCION && typeof global.CG_REPRODUCCION.deriveFemaleReproState === 'function') {
      return global.CG_REPRODUCCION.deriveFemaleReproState;
    }
    return null;
  }

  function normalizeReproConfigReadOnly(rawVal) {
    if (DB && typeof DB.normalizeReproConfig === 'function') {
      return DB.normalizeReproConfig(rawVal);
    }
    const src = rawVal && typeof rawVal === 'object' ? rawVal : {};
    return src;
  }

  /* ========================================================================
     Cálculos Puros de los 4 Informes (100 % Solo Lectura)
     ======================================================================== */

  function computeCensoICA(animals, todayISO) {
    const today = (typeof todayISO === 'string' && parseLocalDateParts(todayISO))
      ? todayISO.trim()
      : getTodayLocalISO();
    const rowsByKey = new Map();
    AGE_ROWS_DEF.forEach((def) => {
      rowsByKey.set(def.key, {
        key: def.key,
        label: def.label,
        detail: def.detail,
        hembras: 0,
        machos: 0,
        sin_definir: 0,
        total: 0
      });
    });

    const totals = { hembras: 0, machos: 0, sin_definir: 0, total: 0 };
    let missingCount = 0;
    let invalidCount = 0;
    let futureCount = 0;

    const categoryCounts = new Map();
    STANDARD_CATEGORIES.forEach((cat) => categoryCounts.set(cat, 0));
    const customCategoryCounts = new Map();
    let sinCategoriaCount = 0;

    const list = Array.isArray(animals) ? animals : [];
    for (let i = 0; i < list.length; i += 1) {
      const a = list[i];
      if (!isActiveAnimal(a)) continue;

      const sexKey = normalizeSexBucket(a.sexo);
      const age = calculateCompletedMonthsLocal(a.fecha_nacimiento, today);
      let rowKey = 'sin_fecha';
      if (age.status === 'ok') {
        if (age.months < 12) rowKey = 'lt1';
        else if (age.months < 24) rowKey = 'y1_2';
        else if (age.months < 36) rowKey = 'y2_3';
        else rowKey = 'gt3';
      } else if (age.status === 'missing') {
        missingCount += 1;
      } else if (age.status === 'invalid') {
        invalidCount += 1;
      } else if (age.status === 'future') {
        futureCount += 1;
      }

      const row = rowsByKey.get(rowKey);
      row[sexKey] += 1;
      row.total += 1;
      totals[sexKey] += 1;
      totals.total += 1;

      const cat = typeof a.categoria === 'string' ? a.categoria.trim() : '';
      if (!cat) {
        sinCategoriaCount += 1;
      } else if (categoryCounts.has(cat)) {
        categoryCounts.set(cat, categoryCounts.get(cat) + 1);
      } else {
        customCategoryCounts.set(cat, (customCategoryCounts.get(cat) || 0) + 1);
      }
    }

    const rows = AGE_ROWS_DEF.map((def) => rowsByKey.get(def.key));
    const byCategory = STANDARD_CATEGORIES.map((cat) => ({
      key: cat,
      label: cat,
      count: categoryCounts.get(cat) || 0
    }));

    const customKeys = Array.from(customCategoryCounts.keys()).sort((a, b) =>
      a.localeCompare(b, 'es-CO', { sensitivity: 'base' })
    );
    customKeys.forEach((cat) => {
      byCategory.push({
        key: cat,
        label: cat,
        count: customCategoryCounts.get(cat) || 0
      });
    });

    if (sinCategoriaCount > 0) {
      byCategory.push({
        key: '__sin_categoria__',
        label: SIN_CATEGORIA_LABEL,
        count: sinCategoriaCount
      });
    }

    const categoryTotal = byCategory.reduce((acc, item) => acc + item.count, 0);

    return {
      todayISO: today,
      totalActivos: totals.total,
      hasSinDefinir: totals.sin_definir > 0,
      rows,
      totals,
      sinFechaDetalle: {
        total: rowsByKey.get('sin_fecha').total,
        missingCount,
        invalidCount,
        futureCount
      },
      byCategory,
      categoryTotal
    };
  }

  function indexReproEventsByAnimal(reproRecords) {
    const map = new Map();
    if (!Array.isArray(reproRecords)) return map;
    for (let i = 0; i < reproRecords.length; i += 1) {
      const rec = reproRecords[i];
      if (!rec || rec.deleted === true) continue;
      if (rec.tipo === 'protocolo_iatf') continue;
      if (rec.tipo === 'repaso_toro') {
        if (!Array.isArray(rec.hembras_expuestas_ids)) continue;
        const seen = new Set();
        for (let j = 0; j < rec.hembras_expuestas_ids.length; j += 1) {
          const aid = typeof rec.hembras_expuestas_ids[j] === 'string'
            ? rec.hembras_expuestas_ids[j].trim()
            : '';
          if (!aid || seen.has(aid)) continue;
          seen.add(aid);
          if (!map.has(aid)) map.set(aid, []);
          map.get(aid).push(rec);
        }
        continue;
      }
      const animalId = typeof rec.animal_id === 'string' ? rec.animal_id.trim() : '';
      if (!animalId) continue;
      if (!map.has(animalId)) map.set(animalId, []);
      map.get(animalId).push(rec);
    }
    return map;
  }

  function createEmptyLoteRow(loteLabel, isSinLote) {
    return {
      lote: loteLabel,
      isSinLote: Boolean(isSinLote),
      total: 0,
      hembras: 0,
      machos: 0,
      sinDefinir: 0,
      vientres: 0,
      prenadas: 0,
      servidas: 0,
      enCelo: 0,
      enRepaso: 0,
      vacias: 0
    };
  }

  function computePorLote(animals, reproRecords, reproConfig, todayISO, nowFranja, deriveFn) {
    const today = (typeof todayISO === 'string' && parseLocalDateParts(todayISO))
      ? todayISO.trim()
      : getTodayLocalISO();
    const franja = (String(nowFranja || '').toUpperCase() === 'PM' || String(nowFranja || '').toUpperCase() === 'AM')
      ? String(nowFranja).toUpperCase()
      : getCurrentLocalFranja();
    const cfg = normalizeReproConfigReadOnly(reproConfig);
    const reproDeriver = typeof deriveFn === 'function' ? deriveFn : resolveReproDeriver();
    const eventsByAnimal = indexReproEventsByAnimal(reproRecords);

    const groups = new Map();
    const sinLoteRow = createEmptyLoteRow(SIN_LOTE_LABEL, true);
    const totals = createEmptyLoteRow('Total', false);

    const list = Array.isArray(animals) ? animals : [];
    for (let i = 0; i < list.length; i += 1) {
      const a = list[i];
      if (!isActiveAnimal(a)) continue;

      const rawLote = typeof a.lote === 'string' ? a.lote.trim() : '';
      let row;
      if (!rawLote) {
        row = sinLoteRow;
      } else {
        const normKey = normalizeText(rawLote);
        if (!groups.has(normKey)) {
          groups.set(normKey, createEmptyLoteRow(rawLote, false));
        }
        row = groups.get(normKey);
      }

      row.total += 1;
      totals.total += 1;

      const sexKey = normalizeSexBucket(a.sexo);
      if (sexKey === 'hembras') {
        row.hembras += 1;
        totals.hembras += 1;
      } else if (sexKey === 'machos') {
        row.machos += 1;
        totals.machos += 1;
      } else {
        row.sinDefinir += 1;
        totals.sinDefinir += 1;
      }

      if (isVientre(a)) {
        row.vientres += 1;
        totals.vientres += 1;

        let reproEstado = 'vacia';
        if (reproDeriver && a.id) {
          const femEvents = eventsByAnimal.get(a.id) || [];
          const derived = reproDeriver(a.id, femEvents, cfg, today, franja);
          if (derived && typeof derived.estado === 'string') {
            reproEstado = derived.estado;
          }
        }

        if (reproEstado === 'prenada') {
          row.prenadas += 1;
          totals.prenadas += 1;
        } else if (reproEstado === 'servida') {
          row.servidas += 1;
          totals.servidas += 1;
        } else if (reproEstado === 'en_celo') {
          row.enCelo += 1;
          totals.enCelo += 1;
        } else if (reproEstado === 'en_repaso') {
          row.enRepaso += 1;
          totals.enRepaso += 1;
        } else {
          row.vacias += 1;
          totals.vacias += 1;
        }
      }
    }

    const rows = Array.from(groups.values()).sort((a, b) =>
      a.lote.localeCompare(b.lote, 'es-CO', { numeric: true, sensitivity: 'base' })
    );
    if (sinLoteRow.total > 0) {
      rows.push(sinLoteRow);
    }

    return {
      todayISO: today,
      hasDeriver: Boolean(reproDeriver),
      hasSinDefinir: totals.sinDefinir > 0,
      rows,
      totals
    };
  }

  function computeBajas(animals, options, todayISO) {
    const opts = options && typeof options === 'object' ? options : {};
    const periodo = (opts.periodo === '365d' || opts.periodo === 'all') ? opts.periodo : '90d';
    const tipoFilter = (typeof opts.tipo === 'string' && opts.tipo.trim()) ? opts.tipo.trim() : 'Todos';
    const today = (typeof todayISO === 'string' && parseLocalDateParts(todayISO))
      ? todayISO.trim()
      : getTodayLocalISO();
    const minDate = periodo === 'all'
      ? ''
      : addCalendarDays(today, -(periodo === '365d' ? 365 : 90));

    const list = Array.isArray(animals) ? animals : [];
    const allBajas = [];
    const extraTypesSet = new Set();

    for (let i = 0; i < list.length; i += 1) {
      const a = list[i];
      if (!isOperationalBaja(a)) continue;
      const estado = getAnimalEstado(a);
      if (!STANDARD_BAJA_TYPES.includes(estado)) {
        extraTypesSet.add(estado);
      }
      const rawFecha = typeof a.fecha_baja === 'string' ? a.fecha_baja.trim() : '';
      const hasValidDate = Boolean(parseLocalDateParts(rawFecha));
      allBajas.push({
        animal: a,
        estado,
        fechaBaja: hasValidDate ? rawFecha : '',
        hasValidDate
      });
    }

    const availableTypes = STANDARD_BAJA_TYPES.concat(
      Array.from(extraTypesSet).sort((a, b) => a.localeCompare(b, 'es-CO', { sensitivity: 'base' }))
    );

    const activeTipoFilter = (tipoFilter === 'Todos' || availableTypes.includes(tipoFilter))
      ? tipoFilter
      : 'Todos';

    let excludedNoDateCount = 0;
    const filtered = [];
    const byTypeMap = new Map();
    availableTypes.forEach((t) => byTypeMap.set(t, 0));
    let totalVentasCOP = 0;

    for (let i = 0; i < allBajas.length; i += 1) {
      const entry = allBajas[i];
      if (activeTipoFilter !== 'Todos' && entry.estado !== activeTipoFilter) {
        continue;
      }

      if (periodo !== 'all') {
        if (!entry.hasValidDate) {
          excludedNoDateCount += 1;
          continue;
        }
        if (entry.fechaBaja < minDate || entry.fechaBaja > today) {
          continue;
        }
      }

      filtered.push(entry);
      byTypeMap.set(entry.estado, (byTypeMap.get(entry.estado) || 0) + 1);
      if (entry.estado === 'Vendido') {
        const valNum = Number(entry.animal && entry.animal.valor_venta);
        if (Number.isFinite(valNum) && valNum > 0) {
          totalVentasCOP += Math.round(valNum);
        }
      }
    }

    filtered.sort((x, y) => {
      if (x.hasValidDate !== y.hasValidDate) {
        return x.hasValidDate ? -1 : 1;
      }
      if (x.hasValidDate && y.hasValidDate && x.fechaBaja !== y.fechaBaja) {
        return y.fechaBaja.localeCompare(x.fechaBaja);
      }
      return compareChapeta(x.animal, y.animal);
    });

    const byType = availableTypes.map((t) => ({
      tipo: t,
      count: byTypeMap.get(t) || 0
    }));

    return {
      todayISO: today,
      periodo,
      minDate,
      tipo: activeTipoFilter,
      availableTypes,
      totalAllBajas: allBajas.length,
      filtered,
      byType,
      excludedNoDateCount,
      totalVentasCOP
    };
  }

  function computeIncompletos(animals, photoAnimalIdsSet, chipFilter, todayISO) {
    const today = (typeof todayISO === 'string' && parseLocalDateParts(todayISO))
      ? todayISO.trim()
      : getTodayLocalISO();
    const photoSet = photoAnimalIdsSet instanceof Set ? photoAnimalIdsSet : new Set();

    const counts = { todos: 0 };
    INCOMPLETOS_FIELDS.forEach((f) => {
      counts[f.key] = 0;
    });

    let totalActivos = 0;
    const allIncomplete = [];
    const list = Array.isArray(animals) ? animals : [];

    for (let i = 0; i < list.length; i += 1) {
      const a = list[i];
      if (!isActiveAnimal(a)) continue;
      totalActivos += 1;

      const missingKeys = [];

      const rawFecha = typeof a.fecha_nacimiento === 'string' ? a.fecha_nacimiento.trim() : '';
      if (!rawFecha || !parseLocalDateParts(rawFecha) || rawFecha > today) {
        missingKeys.push('sin_fecha');
      }

      if (!String(a.lote || '').trim()) {
        missingKeys.push('sin_lote');
      }

      if (!String(a.raza || '').trim()) {
        missingKeys.push('sin_raza');
      }

      const hasMadre = Boolean(String(a.madre_id || '').trim() || String(a.madre || '').trim());
      if (!hasMadre) {
        missingKeys.push('sin_madre');
      }

      const hasPadre = Boolean(String(a.padre_id || '').trim() || String(a.padre || '').trim());
      if (!hasPadre) {
        missingKeys.push('sin_padre');
      }

      const trimmedAnimalId = String(a.id || '').trim();
      if (!trimmedAnimalId || !photoSet.has(trimmedAnimalId)) {
        missingKeys.push('sin_foto');
      }

      if (!String(a.hierro || '').trim()) {
        missingKeys.push('sin_hierro');
      }

      if (missingKeys.length > 0) {
        counts.todos += 1;
        missingKeys.forEach((key) => {
          counts[key] += 1;
        });
        allIncomplete.push({
          animal: a,
          missingKeys,
          missingLabels: missingKeys.map((k) => INCOMPLETOS_FIELD_BY_KEY[k].label),
          missingShortLabels: missingKeys.map((k) => INCOMPLETOS_FIELD_BY_KEY[k].shortLabel)
        });
      }
    }

    const activeChip = (chipFilter === 'todos' || Object.prototype.hasOwnProperty.call(INCOMPLETOS_FIELD_BY_KEY, chipFilter))
      ? chipFilter
      : 'todos';

    const items = allIncomplete
      .filter((entry) => activeChip === 'todos' || entry.missingKeys.includes(activeChip))
      .sort((x, y) => compareChapeta(x.animal, y.animal));

    return {
      todayISO: today,
      totalActivos,
      activeChip,
      counts,
      items
    };
  }

  /* ========================================================================
     Generador CSV (UTF-8 BOM, RFC-4180, Protección CSV Injection)
     ======================================================================== */

  function escapeCsvCell(value) {
    if (value === null || typeof value === 'undefined') {
      return '';
    }
    if (typeof value === 'number') {
      return Number.isFinite(value) ? String(value) : '';
    }
    let str = String(value);
    // Protección contra CSV Injection solo en valores de texto
    if (/^\s*[=+\-@]|^[\t\r]/.test(str)) {
      str = "'" + str;
    }
    if (/[",\r\n]/.test(str)) {
      return '"' + str.replace(/"/g, '""') + '"';
    }
    return str;
  }

  function buildCsvString(rows) {
    if (!Array.isArray(rows) || rows.length === 0) return '';
    return rows
      .map((row) => (Array.isArray(row) ? row.map(escapeCsvCell).join(',') : ''))
      .join('\r\n');
  }

  function getPeriodoLabel(periodo) {
    const found = BAJA_PERIODOS.find((p) => p.id === periodo);
    return found ? found.label : '90 días';
  }

  function buildActiveFilterDescription(subtabId) {
    if (subtabId === 'censo') {
      return 'Animales activos';
    }
    if (subtabId === 'lotes') {
      return 'Animales activos agrupados por lote';
    }
    if (subtabId === 'bajas') {
      const tipoTxt = state.bajasTipo === 'Todos' ? 'Todos los tipos' : state.bajasTipo;
      return `Periodo: ${getPeriodoLabel(state.bajasPeriodo)} · Tipo: ${tipoTxt}`;
    }
    if (subtabId === 'incompletos') {
      const chipTxt = state.incompletosChip === 'todos'
        ? 'Todos con faltantes'
        : (INCOMPLETOS_FIELD_BY_KEY[state.incompletosChip]
          ? INCOMPLETOS_FIELD_BY_KEY[state.incompletosChip].label
          : 'Todos con faltantes');
      return `Animales activos · Filtro: ${chipTxt}`;
    }
    return '';
  }

  function buildExportForActiveSubtab() {
    const todayISO = state.todayISO || getTodayLocalISO();
    const tab = SUBTAB_BY_ID[state.activeSubtab] || SUBTABS[0];
    const fileName = `${tab.filePrefix}_${todayISO}.csv`;

    if (tab.id === 'censo') {
      const censo = computeCensoICA(state.animals, todayISO);
      const header = ['Rango etario', 'Hembras', 'Machos'];
      if (censo.hasSinDefinir) header.push('Sin definir');
      header.push('Total');

      const rows = [header];
      censo.rows.forEach((r) => {
        const line = [r.label, r.hembras, r.machos];
        if (censo.hasSinDefinir) line.push(r.sin_definir);
        line.push(r.total);
        rows.push(line);
      });
      const totalLine = ['Total', censo.totals.hembras, censo.totals.machos];
      if (censo.hasSinDefinir) totalLine.push(censo.totals.sin_definir);
      totalLine.push(censo.totals.total);
      rows.push(totalLine);

      rows.push([]);
      rows.push(['Resumen por categoría', 'Cantidad']);
      censo.byCategory.forEach((c) => {
        rows.push([c.label, c.count]);
      });
      rows.push(['Total', censo.categoryTotal]);

      return { fileName, title: tab.title, csvContent: buildCsvString(rows) };
    }

    if (tab.id === 'lotes') {
      const data = computePorLote(
        state.animals,
        state.reproRecords,
        state.reproConfig,
        todayISO,
        state.nowFranja
      );
      const header = ['Lote', 'Total', 'Hembras', 'Machos'];
      if (data.hasSinDefinir) header.push('Sin definir');
      header.push('Vientres', 'Preñada', 'Servida', 'En celo', 'En repaso', 'Vacía');

      const rows = [header];
      data.rows.forEach((r) => {
        const line = [r.lote, r.total, r.hembras, r.machos];
        if (data.hasSinDefinir) line.push(r.sinDefinir);
        line.push(r.vientres, r.prenadas, r.servidas, r.enCelo, r.enRepaso, r.vacias);
        rows.push(line);
      });
      const totalLine = ['Total', data.totals.total, data.totals.hembras, data.totals.machos];
      if (data.hasSinDefinir) totalLine.push(data.totals.sinDefinir);
      totalLine.push(
        data.totals.vientres,
        data.totals.prenadas,
        data.totals.servidas,
        data.totals.enCelo,
        data.totals.enRepaso,
        data.totals.vacias
      );
      rows.push(totalLine);

      return { fileName, title: tab.title, csvContent: buildCsvString(rows) };
    }

    if (tab.id === 'bajas') {
      const data = computeBajas(
        state.animals,
        { periodo: state.bajasPeriodo, tipo: state.bajasTipo },
        todayISO
      );
      const rows = [[
        'Chapeta',
        'Nombre',
        'Estado',
        'Fecha baja',
        'Sexo',
        'Categoría',
        'Raza',
        'Lote',
        'Motivo baja',
        'Valor venta COP'
      ]];

      data.filtered.forEach((entry) => {
        const a = entry.animal;
        const valRaw = a.valor_venta;
        const hasVal = valRaw !== null && typeof valRaw !== 'undefined' && valRaw !== '' && Number.isFinite(Number(valRaw));
        rows.push([
          String(a.chapeta || ''),
          String(a.nombre || ''),
          entry.estado,
          entry.hasValidDate ? entry.fechaBaja : SIN_FECHA_BAJA_LABEL,
          String(a.sexo || ''),
          String(a.categoria || ''),
          String(a.raza || ''),
          String(a.lote || ''),
          String(a.motivo_baja || ''),
          hasVal ? Math.round(Number(valRaw)) : ''
        ]);
      });

      return { fileName, title: tab.title, csvContent: buildCsvString(rows) };
    }

    // incompletos
    const data = computeIncompletos(
      state.animals,
      state.photoAnimalIds,
      state.incompletosChip,
      todayISO
    );
    const rows = [[
      'Chapeta',
      'Nombre',
      'Sexo',
      'Categoría',
      'Lote',
      'Raza',
      'Hierro',
      'Fecha nacimiento',
      'Cantidad faltantes',
      'Datos faltantes'
    ]];

    data.items.forEach((entry) => {
      const a = entry.animal;
      rows.push([
        String(a.chapeta || ''),
        String(a.nombre || ''),
        String(a.sexo || ''),
        String(a.categoria || ''),
        String(a.lote || ''),
        String(a.raza || ''),
        String(a.hierro || ''),
        String(a.fecha_nacimiento || ''),
        entry.missingKeys.length,
        entry.missingLabels.join('; ')
      ]);
    });

    return { fileName, title: tab.title, csvContent: buildCsvString(rows) };
  }

  function setExportButtonsDisabled(forceDisabled) {
    if (!boundOutlet) return;
    const effectiveDisabled = Boolean(
      forceDisabled || state.isExporting || state.isPrinting || state.loading || state.loadError
    );
    boundOutlet
      .querySelectorAll(
        '[data-informes-action="download-csv"], [data-informes-action="share-csv"], [data-informes-action="print"]'
      )
      .forEach((btn) => {
        btn.disabled = effectiveDisabled;
      });
  }

  async function handleDownloadCsv() {
    if (state.isExporting || state.isPrinting || state.loading || Boolean(state.loadError)) return;
    state.isExporting = true;
    setExportButtonsDisabled(true);

    try {
      const { fileName, csvContent } = buildExportForActiveSubtab();
      const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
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
        setTimeout(() => {
          try {
            URL.revokeObjectURL(objectUrl);
          } catch (_e) { /* noop */ }
        }, CSV_DOWNLOAD_REVOKE_DELAY_MS);
      }
      host.showToast(`Archivo "${fileName}" descargado.`);
    } catch (err) {
      host.reportError(err, 'No se pudo descargar el CSV');
      host.showToast('No se pudo descargar el archivo CSV.');
    } finally {
      state.isExporting = false;
      setExportButtonsDisabled(false);
    }
  }

  async function handleShareCsv() {
    if (state.isExporting || state.isPrinting || state.loading || Boolean(state.loadError)) return;

    if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
      host.showToast('Este navegador no permite compartir archivos directamente. Use "Descargar CSV".');
      return;
    }

    state.isExporting = true;
    setExportButtonsDisabled(true);

    try {
      const { fileName, title, csvContent } = buildExportForActiveSubtab();
      const bomContent = '\uFEFF' + csvContent;
      const shareTitle = `Hatajo — ${title}`;
      const canCheckShare = typeof navigator.canShare === 'function';
      const hasFileCtor = typeof File === 'function';

      let shared = false;

      // 1. Intentar File .csv cuando canShare lo soporte
      if (hasFileCtor && canCheckShare) {
        try {
          const csvFile = new File([bomContent], fileName, { type: 'text/csv;charset=utf-8' });
          if (navigator.canShare({ files: [csvFile] })) {
            await navigator.share({ files: [csvFile], title: shareTitle });
            shared = true;
          }
        } catch (err) {
          if (err && err.name === 'AbortError') return;
          // Chrome Android puede rechazar MIME text/csv; continuar con respaldo .txt
        }
      }

      // 2. Respaldo File .txt (patrón probado en Chrome Android)
      if (!shared && hasFileCtor && canCheckShare) {
        try {
          const txtName = fileName.replace(/\.csv$/i, '.txt');
          const txtFile = new File([bomContent], txtName, { type: 'text/plain;charset=utf-8' });
          if (navigator.canShare({ files: [txtFile] })) {
            await navigator.share({ files: [txtFile], title: shareTitle });
            shared = true;
          }
        } catch (err) {
          if (err && err.name === 'AbortError') return;
        }
      }

      // 3. Respaldo texto plano
      if (!shared) {
        try {
          await navigator.share({ title: shareTitle, text: csvContent });
          shared = true;
        } catch (err) {
          if (err && err.name === 'AbortError') return;
          throw err;
        }
      }

      if (shared) {
        host.showToast('Informe listo para compartir.');
      }
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return;
      }
      host.reportError(err, 'No se pudo compartir el CSV');
      host.showToast('No se pudo compartir el informe. Pruebe con "Descargar CSV".');
    } finally {
      state.isExporting = false;
      setExportButtonsDisabled(false);
    }
  }

  function handlePrint() {
    if (state.loading || state.isExporting || state.isPrinting || Boolean(state.loadError)) {
      return;
    }
    if (typeof window === 'undefined' || typeof window.print !== 'function') {
      host.showToast('La impresión no está disponible en este navegador.');
      return;
    }

    state.isPrinting = true;
    setExportButtonsDisabled(true);
    let printStarted = false;
    try {
      window.print();
      printStarted = true;
    } catch (err) {
      host.reportError(err, 'No se pudo iniciar la impresión');
      host.showToast('No se pudo abrir la ventana de impresión.');
    } finally {
      if (printCooldownTimer) {
        clearTimeout(printCooldownTimer);
        printCooldownTimer = null;
      }
      if (printStarted) {
        printCooldownTimer = setTimeout(() => {
          printCooldownTimer = null;
          state.isPrinting = false;
          setExportButtonsDisabled(false);
        }, PRINT_COOLDOWN_MS);
      } else {
        state.isPrinting = false;
        setExportButtonsDisabled(false);
      }
    }
  }

  /* ========================================================================
     Carga 100 % de Solo Lectura desde IndexedDB (sin blobs de fotos en RAM)
     ======================================================================== */

  async function loadPhotoAnimalIdsSet() {
    if (!DB || typeof DB.openDB !== 'function') {
      return new Set();
    }
    const db = await DB.openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('fotos', 'readonly');
      const store = tx.objectStore('fotos');
      const index = store.index('animal_id');
      const ids = new Set();
      const req = index.openKeyCursor(null, 'nextunique');

      req.onsuccess = (event) => {
        const cursor = event.target.result;
        if (!cursor) return;
        if (typeof cursor.key === 'string' && cursor.key.trim() !== '') {
          ids.add(cursor.key.trim());
        }
        cursor.continue();
      };

      tx.oncomplete = () => resolve(ids);
      tx.onerror = () => reject(new Error(`Error leyendo claves de fotos: ${tx.error ? tx.error.message : 'fallo'}`));
      tx.onabort = () => reject(new Error(`Lectura de claves de fotos abortada: ${tx.error ? tx.error.message : 'abortada'}`));
    });
  }

  async function loadDataFromDB() {
    if (!DB) {
      state.loadError = 'La base de datos local no está disponible.';
      state.loading = false;
      return;
    }

    const reqId = (loadSeq += 1);
    state.loading = true;
    state.loadError = '';

    try {
      const results = await Promise.all([
        DB.getAll('animales'),
        DB.getAll('reproduccion'),
        loadPhotoAnimalIdsSet(),
        DB.getById('config', 'finca_nombre'),
        DB.getById('config', 'operador_nombre'),
        DB.getById('config', 'ultimo_hierro'),
        DB.getById('config', 'repro_config')
      ]);

      if (reqId !== loadSeq || !state.isMounted) {
        return;
      }

      const fincaEntry = results[3];
      const operadorEntry = results[4];
      const hierroEntry = results[5];
      const reproConfigEntry = results[6];

      state.animals = Array.isArray(results[0]) ? results[0] : [];
      state.reproRecords = Array.isArray(results[1]) ? results[1] : [];
      state.photoAnimalIds = results[2] instanceof Set ? results[2] : new Set();
      state.fincaNombre = (fincaEntry && typeof fincaEntry.valor === 'string') ? fincaEntry.valor.trim() : '';
      state.operadorNombre = (operadorEntry && typeof operadorEntry.valor === 'string') ? operadorEntry.valor.trim() : '';
      state.ultimoHierro = (hierroEntry && typeof hierroEntry.valor === 'string') ? hierroEntry.valor.trim() : '';
      state.reproConfig = normalizeReproConfigReadOnly(
        reproConfigEntry && reproConfigEntry.valor ? reproConfigEntry.valor : null
      );
      state.todayISO = getTodayLocalISO();
      state.nowFranja = getCurrentLocalFranja();
      state.loaded = true;
      state.loadError = '';
    } catch (err) {
      if (reqId !== loadSeq || !state.isMounted) {
        return;
      }
      state.loadError = err && err.message ? err.message : 'No se pudieron leer los datos para generar los informes.';
      host.reportError(err, 'Error cargando datos de Informes');
    } finally {
      if (reqId === loadSeq && state.isMounted) {
        state.loading = false;
        renderContentInPlace();
      }
    }
  }

  /* ========================================================================
     Renderizado de Interfaz (4 Sub-pestañas + Encabezado Imprimible)
     ======================================================================== */

  function renderPrintHeaderHTML() {
    const tab = SUBTAB_BY_ID[state.activeSubtab] || SUBTABS[0];
    const todayISO = state.todayISO || getTodayLocalISO();
    const filterDesc = buildActiveFilterDescription(tab.id);
    const metaItems = [`Fecha: ${todayISO}`];
    if (state.fincaNombre) metaItems.push(`Finca: ${state.fincaNombre}`);
    if (state.operadorNombre) metaItems.push(`Operador: ${state.operadorNombre}`);
    if (state.ultimoHierro) metaItems.push(`Hierro: ${state.ultimoHierro}`);

    return `
      <header class="informes-print-header">
        <div class="informes-print-header__brand">Hatajo</div>
        <h2 class="informes-print-header__title">${esc(tab.title)}</h2>
        ${filterDesc ? `<p class="informes-print-header__filters">${esc(filterDesc)}</p>` : ''}
        <p class="informes-print-header__meta">${esc(metaItems.join(' · '))}</p>
      </header>
    `;
  }

  function renderToolbarHTML() {
    const disabledAttr = (state.isExporting || state.isPrinting || state.loading || Boolean(state.loadError)) ? ' disabled' : '';
    return `
      <div class="informes-toolbar no-print" role="group" aria-label="Exportar o imprimir informe">
        <button type="button" class="btn btn--primary btn--sm" data-informes-action="download-csv"${disabledAttr}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
            <polyline points="7 10 12 15 17 10"/>
            <line x1="12" y1="15" x2="12" y2="3"/>
          </svg>
          <span>Descargar CSV</span>
        </button>
        <button type="button" class="btn btn--secondary btn--sm" data-informes-action="share-csv"${disabledAttr}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="18" cy="5" r="3"/>
            <circle cx="6" cy="12" r="3"/>
            <circle cx="18" cy="19" r="3"/>
            <line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/>
            <line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/>
          </svg>
          <span>Compartir CSV</span>
        </button>
        <button type="button" class="btn btn--secondary btn--sm" data-informes-action="print"${disabledAttr}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="6 9 6 2 18 2 18 9"/>
            <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/>
            <rect x="6" y="14" width="12" height="8"/>
          </svg>
          <span>Imprimir / PDF</span>
        </button>
      </div>
    `;
  }

  function renderCensoPanelHTML() {
    const censo = computeCensoICA(state.animals, state.todayISO);
    const notes = [];
    if (censo.sinFechaDetalle.invalidCount > 0) {
      notes.push(`${censo.sinFechaDetalle.invalidCount} registro(s) con fecha de nacimiento inválida`);
    }
    if (censo.sinFechaDetalle.futureCount > 0) {
      notes.push(`${censo.sinFechaDetalle.futureCount} registro(s) con fecha de nacimiento futura`);
    }

    const rowsHTML = censo.rows.map((r) => {
      const isSinFechaActionable = r.key === 'sin_fecha' && r.total > 0;
      const labelCell = isSinFechaActionable
        ? `<button type="button" class="informes-row-link" data-informes-action="goto-incompletos-sin-fecha">
            <span>${esc(r.label)}</span>
            <span class="informes-row-link__hint no-print">Ver incompletos →</span>
          </button>`
        : `<span>${esc(r.label)}</span>`;

      return `
        <tr class="${isSinFechaActionable ? 'informes-row--actionable' : ''}">
          <td>${labelCell}</td>
          <td class="num">${r.hembras}</td>
          <td class="num">${r.machos}</td>
          ${censo.hasSinDefinir ? `<td class="num">${r.sin_definir}</td>` : ''}
          <td class="num informes-cell-total">${r.total}</td>
        </tr>
      `;
    }).join('');

    const categoryRowsHTML = censo.byCategory.map((c) => `
      <tr>
        <td>${esc(c.label)}</td>
        <td class="num informes-cell-total">${c.count}</td>
      </tr>
    `).join('');

    return `
      <article class="field-card informes-card">
        <div class="field-card__header">
          <div>
            <h2 class="field-card__title">Censo ICA por edad y sexo</h2>
            <p class="field-card__subtitle">Solo animales activos · Fecha de corte: ${esc(censo.todayISO)}</p>
          </div>
          <span class="phase-badge phase-badge--active">${censo.totalActivos} activos</span>
        </div>

        <div class="informes-table-wrap">
          <table class="informes-table">
            <thead>
              <tr>
                <th>Rango etario</th>
                <th class="num">Hembras</th>
                <th class="num">Machos</th>
                ${censo.hasSinDefinir ? '<th class="num">Sin definir</th>' : ''}
                <th class="num">Total</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHTML}
            </tbody>
            <tfoot>
              <tr class="informes-total-row">
                <td>Total</td>
                <td class="num">${censo.totals.hembras}</td>
                <td class="num">${censo.totals.machos}</td>
                ${censo.hasSinDefinir ? `<td class="num">${censo.totals.sin_definir}</td>` : ''}
                <td class="num">${censo.totals.total}</td>
              </tr>
            </tfoot>
          </table>
        </div>

        ${notes.length > 0 ? `
          <p class="informes-note informes-note--warn">
            Nota: dentro de <strong>Sin fecha de nacimiento</strong> se incluyen ${esc(notes.join(' y '))}.
          </p>
        ` : ''}
      </article>

      <article class="field-card informes-card">
        <div class="field-card__header">
          <div>
            <h2 class="field-card__title">Resumen por categoría</h2>
            <p class="field-card__subtitle">Animales activos distribuidos por categoría actual.</p>
          </div>
        </div>

        <div class="informes-table-wrap">
          <table class="informes-table">
            <thead>
              <tr>
                <th>Categoría</th>
                <th class="num">Cantidad</th>
              </tr>
            </thead>
            <tbody>
              ${categoryRowsHTML}
            </tbody>
            <tfoot>
              <tr class="informes-total-row">
                <td>Total</td>
                <td class="num">${censo.categoryTotal}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </article>
    `;
  }

  function renderLotesPanelHTML() {
    const data = computePorLote(
      state.animals,
      state.reproRecords,
      state.reproConfig,
      state.todayISO,
      state.nowFranja
    );

    if (data.rows.length === 0) {
      return `
        <article class="field-card empty-state">
          <h2 class="empty-state__title">Sin animales activos</h2>
          <p class="empty-state__desc">Cuando registre animales activos, verá aquí el resumen por lote y estado reproductivo de vientres.</p>
        </article>
      `;
    }

    const rowsHTML = data.rows.map((r) => {
      const celoRepTotal = r.enCelo + r.enRepaso;
      const celoRepSub = (r.enCelo > 0 || r.enRepaso > 0)
        ? `<span class="informes-subcell">${r.enCelo} celo · ${r.enRepaso} rep.</span>`
        : '';

      return `
        <tr class="${r.isSinLote ? 'informes-row--muted' : ''}">
          <td>${esc(r.lote)}</td>
          <td class="num informes-cell-total">${r.total}</td>
          <td class="num">${r.hembras}</td>
          <td class="num">${r.machos}</td>
          ${data.hasSinDefinir ? `<td class="num">${r.sinDefinir}</td>` : ''}
          <td class="num">${r.vientres}</td>
          <td class="num">${r.prenadas}</td>
          <td class="num">${r.servidas}</td>
          <td class="num">${celoRepTotal}${celoRepSub}</td>
          <td class="num">${r.vacias}</td>
        </tr>
      `;
    }).join('');

    const totalCeloRep = data.totals.enCelo + data.totals.enRepaso;
    const totalCeloRepSub = (data.totals.enCelo > 0 || data.totals.enRepaso > 0)
      ? `<span class="informes-subcell">${data.totals.enCelo} celo · ${data.totals.enRepaso} rep.</span>`
      : '';

    return `
      <article class="field-card informes-card">
        <div class="field-card__header">
          <div>
            <h2 class="field-card__title">Resumen por lote</h2>
            <p class="field-card__subtitle">Activos y estado reproductivo derivado de vientres (Vaca y Novilla).</p>
          </div>
          <span class="phase-badge phase-badge--active">${data.totals.total} activos</span>
        </div>

        <div class="informes-table-wrap">
          <table class="informes-table informes-table--compact">
            <thead>
              <tr>
                <th>Lote</th>
                <th class="num">Total</th>
                <th class="num">H</th>
                <th class="num">M</th>
                ${data.hasSinDefinir ? '<th class="num">Sin def.</th>' : ''}
                <th class="num">Vientres</th>
                <th class="num">Preñ.</th>
                <th class="num">Serv.</th>
                <th class="num">Celo/Rep.</th>
                <th class="num">Vacía</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHTML}
            </tbody>
            <tfoot>
              <tr class="informes-total-row">
                <td>Total</td>
                <td class="num">${data.totals.total}</td>
                <td class="num">${data.totals.hembras}</td>
                <td class="num">${data.totals.machos}</td>
                ${data.hasSinDefinir ? `<td class="num">${data.totals.sinDefinir}</td>` : ''}
                <td class="num">${data.totals.vientres}</td>
                <td class="num">${data.totals.prenadas}</td>
                <td class="num">${data.totals.servidas}</td>
                <td class="num">${totalCeloRep}${totalCeloRepSub}</td>
                <td class="num">${data.totals.vacias}</td>
              </tr>
            </tfoot>
          </table>
        </div>

        ${!data.hasDeriver ? `
          <p class="informes-note informes-note--warn">
            No se encontró el módulo reproductivo para derivar el estado de vientres.
          </p>
        ` : ''}
      </article>
    `;
  }

  function renderBajasPanelHTML() {
    const data = computeBajas(
      state.animals,
      { periodo: state.bajasPeriodo, tipo: state.bajasTipo },
      state.todayISO
    );

    const periodChipsHTML = BAJA_PERIODOS.map((p) => {
      const active = data.periodo === p.id;
      return `
        <button
          type="button"
          class="informes-chip${active ? ' is-active' : ''}"
          data-informes-baja-periodo="${esc(p.id)}"
          aria-pressed="${active ? 'true' : 'false'}"
        >${esc(p.label)}</button>
      `;
    }).join('');

    const typeOptionsHTML = ['Todos'].concat(data.availableTypes).map((t) => `
      <option value="${esc(t)}"${data.tipo === t ? ' selected' : ''}>${esc(t)}</option>
    `).join('');

    const typeTilesHTML = data.byType.map((entry) => `
      <div class="informes-metric-tile">
        <span class="informes-metric-tile__num">${entry.count}</span>
        <span class="informes-metric-tile__label">${esc(entry.tipo)}</span>
      </div>
    `).join('');

    let listHTML = '';
    if (data.totalAllBajas === 0) {
      listHTML = `
        <article class="field-card empty-state">
          <h2 class="empty-state__title">Sin bajas registradas</h2>
          <p class="empty-state__desc">Cuando registre una salida operativa (Vendido, Muerto o Descarte), aparecerá en este informe.</p>
        </article>
      `;
    } else if (data.filtered.length === 0) {
      listHTML = `
        <article class="field-card empty-state">
          <h2 class="empty-state__title">Sin bajas en este filtro</h2>
          <p class="empty-state__desc">Pruebe ampliando el periodo a "Todo" o cambiando el tipo de baja.</p>
        </article>
      `;
    } else {
      listHTML = `
        <div class="informes-list" role="list">
          ${data.filtered.map((entry) => {
            const a = entry.animal;
            const hasValor = a.valor_venta !== null && typeof a.valor_venta !== 'undefined' && a.valor_venta !== '' && Number.isFinite(Number(a.valor_venta));
            const fechaTexto = entry.hasValidDate ? formatDateDisplay(entry.fechaBaja) : SIN_FECHA_BAJA_LABEL;
            return `
              <button
                type="button"
                class="informes-item-card"
                data-informes-open-animal="${esc(a.id)}"
                role="listitem"
              >
                <div class="informes-item-card__head">
                  <div class="informes-item-card__id">
                    <span class="animal-card__chapeta">#${esc(a.chapeta || 'S/N')}</span>
                    ${a.nombre ? `<span class="animal-card__nombre">${esc(a.nombre)}</span>` : ''}
                  </div>
                  <span class="${getEstadoBadgeClass(entry.estado)}">${esc(entry.estado)}</span>
                </div>
                <div class="informes-item-card__meta">
                  <span class="meta-pill${entry.hasValidDate ? '' : ' meta-pill--warn'}">${esc(fechaTexto)}</span>
                  ${a.sexo ? `<span class="meta-pill">${esc(a.sexo)}</span>` : ''}
                  ${a.categoria ? `<span class="meta-pill meta-pill--cat">${esc(a.categoria)}</span>` : ''}
                  ${a.lote ? `<span class="meta-pill">${esc(a.lote)}</span>` : ''}
                  ${a.raza ? `<span class="meta-pill">${esc(a.raza)}</span>` : ''}
                  ${hasValor ? `<span class="meta-pill meta-pill--money">${esc(formatCOP(a.valor_venta))}</span>` : ''}
                </div>
                ${a.motivo_baja ? `<p class="informes-item-card__note">${esc(a.motivo_baja)}</p>` : ''}
              </button>
            `;
          }).join('')}
        </div>
      `;
    }

    return `
      <section class="field-card informes-filters no-print" aria-label="Filtros de bajas">
        <div class="informes-filter-row">
          <span class="informes-filter-label">Periodo</span>
          <div class="informes-chips" role="group" aria-label="Filtrar bajas por periodo">
            ${periodChipsHTML}
          </div>
        </div>
        <div class="informes-filter-row informes-filter-row--select">
          <label class="informes-filter-label" for="informes-bajas-tipo">Tipo de baja</label>
          <select id="informes-bajas-tipo" class="form-input form-select informes-select">
            ${typeOptionsHTML}
          </select>
        </div>
      </section>

      <article class="field-card informes-summary-card">
        <div class="informes-metrics-grid">
          <div class="informes-metric-tile informes-metric-tile--total">
            <span class="informes-metric-tile__num">${data.filtered.length}</span>
            <span class="informes-metric-tile__label">Total filtrado</span>
          </div>
          ${typeTilesHTML}
        </div>
        ${data.totalVentasCOP > 0 ? `
          <div class="sales-total-bar">Total ventas en el filtro: <strong>${esc(formatCOP(data.totalVentasCOP))}</strong></div>
        ` : ''}
      </article>

      ${data.excludedNoDateCount > 0 ? `
        <div class="informes-note informes-note--warn" role="status">
          <span>
            <strong>${data.excludedNoDateCount}</strong> ${data.excludedNoDateCount === 1 ? 'baja sin fecha válida quedó fuera' : 'bajas sin fecha válida quedaron fuera'} del periodo ${esc(getPeriodoLabel(data.periodo))}.
          </span>
          <button type="button" class="btn-link no-print" data-informes-baja-periodo="all">Ver en Todo</button>
        </div>
      ` : ''}

      ${listHTML}
    `;
  }

  function renderIncompletosPanelHTML() {
    const data = computeIncompletos(
      state.animals,
      state.photoAnimalIds,
      state.incompletosChip,
      state.todayISO
    );

    const chips = [
      { key: 'todos', label: 'Todos con faltantes', count: data.counts.todos }
    ].concat(
      INCOMPLETOS_FIELDS.map((f) => ({
        key: f.key,
        label: f.label,
        count: data.counts[f.key] || 0
      }))
    );

    const chipsHTML = chips.map((c) => {
      const active = data.activeChip === c.key;
      return `
        <button
          type="button"
          class="informes-chip${active ? ' is-active' : ''}"
          data-informes-incomp-chip="${esc(c.key)}"
          aria-pressed="${active ? 'true' : 'false'}"
        >
          <span>${esc(c.label)}</span>
          <span class="informes-chip__count">${c.count}</span>
        </button>
      `;
    }).join('');

    let listHTML = '';
    if (data.totalActivos === 0) {
      listHTML = `
        <article class="field-card empty-state">
          <h2 class="empty-state__title">Sin animales activos</h2>
          <p class="empty-state__desc">Cuando registre animales activos, aquí podrá revisar cuáles tienen datos pendientes por completar.</p>
        </article>
      `;
    } else if (data.counts.todos === 0) {
      listHTML = `
        <article class="field-card empty-state">
          <h2 class="empty-state__title">Todo el hato está completo</h2>
          <p class="empty-state__desc">Ningún animal activo tiene campos obligatorios, genealogía, foto ni hierro pendientes.</p>
        </article>
      `;
    } else if (data.items.length === 0) {
      listHTML = `
        <article class="field-card empty-state">
          <h2 class="empty-state__title">Sin pendientes en este filtro</h2>
          <p class="empty-state__desc">Ningún animal activo tiene este dato faltante.</p>
        </article>
      `;
    } else {
      listHTML = `
        <p class="informes-count-line">
          Mostrando <strong>${data.items.length}</strong> ${data.items.length === 1 ? 'animal activo' : 'animales activos'}
        </p>
        <div class="informes-list" role="list">
          ${data.items.map((entry) => {
            const a = entry.animal;
            const tagsHTML = entry.missingShortLabels.map((lbl) =>
              `<span class="informes-missing-tag">${esc(lbl)}</span>`
            ).join('');
            return `
              <button
                type="button"
                class="informes-item-card"
                data-informes-open-animal="${esc(a.id)}"
                role="listitem"
              >
                <div class="informes-item-card__head">
                  <div class="informes-item-card__id">
                    <span class="animal-card__chapeta">#${esc(a.chapeta || 'S/N')}</span>
                    ${a.nombre ? `<span class="animal-card__nombre">${esc(a.nombre)}</span>` : ''}
                  </div>
                  <span class="informes-item-card__arrow no-print" aria-hidden="true">›</span>
                </div>
                <div class="informes-item-card__meta">
                  ${a.categoria ? `<span class="meta-pill meta-pill--cat">${esc(a.categoria)}</span>` : ''}
                  <span class="meta-pill">${esc(a.lote && String(a.lote).trim() ? String(a.lote).trim() : SIN_LOTE_LABEL)}</span>
                </div>
                <div class="informes-missing-tags">${tagsHTML}</div>
              </button>
            `;
          }).join('')}
        </div>
      `;
    }

    return `
      <section class="field-card informes-filters no-print" aria-label="Filtrar animales con datos faltantes">
        <div class="informes-chips" role="group" aria-label="Tipos de datos faltantes">
          ${chipsHTML}
        </div>
      </section>
      ${listHTML}
    `;
  }

  function getIncompletosBadgeCount() {
    if (!state.loaded) return 0;
    const data = computeIncompletos(state.animals, state.photoAnimalIds, 'todos', state.todayISO);
    return data.counts.todos;
  }

  function syncTabsDOM(outlet) {
    if (!outlet) return;
    const incompCount = getIncompletosBadgeCount();
    outlet.querySelectorAll('[data-informes-tab]').forEach((btn) => {
      const id = btn.getAttribute('data-informes-tab');
      const active = id === state.activeSubtab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      if (id === 'incompletos') {
        const oldBadge = btn.querySelector('.informes-tab-badge');
        if (incompCount > 0) {
          if (oldBadge) {
            oldBadge.textContent = String(incompCount);
          } else {
            const span = document.createElement('span');
            span.className = 'informes-tab-badge';
            span.textContent = String(incompCount);
            btn.appendChild(span);
          }
        } else if (oldBadge) {
          oldBadge.remove();
        }
      }
    });
  }

  function renderContentInPlace() {
    if (!boundOutlet || !state.isMounted) return;
    syncTabsDOM(boundOutlet);

    const printSlot = boundOutlet.querySelector('#informes-print-slot');
    if (printSlot) {
      printSlot.innerHTML = renderPrintHeaderHTML();
    }

    const toolbarSlot = boundOutlet.querySelector('#informes-toolbar-slot');
    if (toolbarSlot) {
      toolbarSlot.innerHTML = renderToolbarHTML();
    }

    const panelEl = boundOutlet.querySelector('#informes-tab-panel');
    if (!panelEl) return;
    panelEl.setAttribute('aria-labelledby', `informes-tab-${state.activeSubtab}`);

    if (state.loading) {
      panelEl.innerHTML = `
        <article class="field-card">
          <p class="view-header__desc" style="margin:0;">Cargando información local…</p>
        </article>
      `;
      return;
    }

    if (state.loadError) {
      panelEl.innerHTML = `
        <article class="field-card">
          <h2 class="field-card__title">No se pudo cargar el informe</h2>
          <p class="field-card__subtitle">${esc(state.loadError)}</p>
          <div class="btn-row" style="margin-top:12px;">
            <button type="button" class="btn btn--secondary btn--sm" data-informes-action="retry-load">Reintentar</button>
          </div>
        </article>
      `;
      return;
    }

    if (state.activeSubtab === 'censo') {
      panelEl.innerHTML = renderCensoPanelHTML();
    } else if (state.activeSubtab === 'lotes') {
      panelEl.innerHTML = renderLotesPanelHTML();
    } else if (state.activeSubtab === 'bajas') {
      panelEl.innerHTML = renderBajasPanelHTML();
    } else {
      panelEl.innerHTML = renderIncompletosPanelHTML();
    }
  }

  function switchSubtabInPlace(nextSubtabId, extraOptions) {
    if (!Object.prototype.hasOwnProperty.call(SUBTAB_BY_ID, nextSubtabId)) return;
    if (extraOptions && typeof extraOptions.incompletosChip === 'string') {
      state.incompletosChip = extraOptions.incompletosChip;
    }
    state.activeSubtab = nextSubtabId;
    renderContentInPlace();
  }

  function openAnimalFicha(animalId) {
    if (!animalId) return;
    const animal = state.animals.find((a) => a && a.id === animalId && a.deleted !== true) || null;
    if (!animal) {
      host.showToast('No se encontró la ficha de este animal.');
      return;
    }
    const returnView = getAnimalEstado(animal) !== 'Activo' ? 'hato-bajas' : 'hato-lista';
    if (global.CG_HATO && typeof global.CG_HATO.setSelectedAnimalId === 'function') {
      global.CG_HATO.setSelectedAnimalId(animalId, returnView, { tab: 'identidad' });
    }
    host.navigateToView('hato-ficha', { params: { animalId, returnView } });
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
    return viewName === 'reportes-ica';
  }

  function onBeforeEnter() {
    state.todayISO = getTodayLocalISO();
    state.nowFranja = getCurrentLocalFranja();
  }

  async function onAfterDataSync() {
    if (state.isMounted) {
      await loadDataFromDB();
    }
  }

  function renderView(_viewName, _params, outletArg) {
    const outlet = outletArg || (typeof document !== 'undefined' ? document.getElementById('view-outlet') : null);
    if (!outlet) return;
    boundOutlet = outlet;
    state.isMounted = true;
    state.todayISO = getTodayLocalISO();
    state.nowFranja = getCurrentLocalFranja();

    const tabsHTML = SUBTABS.map((t) => {
      const active = t.id === state.activeSubtab;
      return `
        <button
          type="button"
          id="informes-tab-${esc(t.id)}"
          class="ficha-tab${active ? ' is-active' : ''}"
          role="tab"
          aria-selected="${active ? 'true' : 'false'}"
          aria-controls="informes-tab-panel"
          data-informes-tab="${esc(t.id)}"
        >
          <span>${esc(t.label)}</span>
        </button>
      `;
    }).join('');

    outlet.innerHTML = `
      <div id="informes-print-slot">${renderPrintHeaderHTML()}</div>

      <header class="view-header informes-header-row no-print">
        <div>
          <span class="view-header__kicker">Reportes y Datos</span>
          <h1 class="view-header__title">Informes</h1>
        </div>
        <button type="button" class="btn-link informes-kpis-link" data-informes-action="goto-kpis">
          Estadísticas de preñez en Reproducción →
        </button>
      </header>

      <div class="ficha-tabs-wrap informes-tabs-wrap no-print">
        <div class="ficha-tabs" role="tablist" aria-label="Secciones de Informes">
          ${tabsHTML}
        </div>
      </div>

      <div id="informes-toolbar-slot">${renderToolbarHTML()}</div>

      <div id="informes-tab-panel" role="tabpanel" aria-labelledby="informes-tab-${esc(state.activeSubtab)}"></div>
    `;

    state.loading = true;
    renderContentInPlace();
    loadDataFromDB();
  }

  function detachOutletListeners() {
    if (boundOutlet) {
      if (boundClickHandler) {
        boundOutlet.removeEventListener('click', boundClickHandler);
      }
      if (boundChangeHandler) {
        boundOutlet.removeEventListener('change', boundChangeHandler);
      }
    }
    boundClickHandler = null;
    boundChangeHandler = null;
  }

  function bindViewEvents(_viewName, _params, outletArg) {
    const outlet = outletArg || (typeof document !== 'undefined' ? document.getElementById('view-outlet') : null);
    if (!outlet) return;
    detachOutletListeners();
    boundOutlet = outlet;

    boundClickHandler = (e) => {
      const tabBtn = e.target.closest('[data-informes-tab]');
      if (tabBtn) {
        const nextTab = tabBtn.getAttribute('data-informes-tab');
        if (nextTab && nextTab !== state.activeSubtab) {
          switchSubtabInPlace(nextTab);
        }
        return;
      }

      const actionBtn = e.target.closest('[data-informes-action]');
      if (actionBtn) {
        const action = actionBtn.getAttribute('data-informes-action');
        if (action === 'download-csv') {
          handleDownloadCsv();
        } else if (action === 'share-csv') {
          handleShareCsv();
        } else if (action === 'print') {
          handlePrint();
        } else if (action === 'goto-kpis') {
          host.navigateToView('reportes-prenez');
        } else if (action === 'goto-incompletos-sin-fecha') {
          switchSubtabInPlace('incompletos', { incompletosChip: 'sin_fecha' });
        } else if (action === 'retry-load') {
          loadDataFromDB();
        }
        return;
      }

      const periodoBtn = e.target.closest('[data-informes-baja-periodo]');
      if (periodoBtn) {
        const nextPeriodo = periodoBtn.getAttribute('data-informes-baja-periodo');
        if (nextPeriodo && (nextPeriodo === '90d' || nextPeriodo === '365d' || nextPeriodo === 'all')) {
          state.bajasPeriodo = nextPeriodo;
          renderContentInPlace();
        }
        return;
      }

      const chipBtn = e.target.closest('[data-informes-incomp-chip]');
      if (chipBtn) {
        const nextChip = chipBtn.getAttribute('data-informes-incomp-chip');
        if (nextChip) {
          state.incompletosChip = nextChip;
          renderContentInPlace();
        }
        return;
      }

      const animalBtn = e.target.closest('[data-informes-open-animal]');
      if (animalBtn) {
        const animalId = animalBtn.getAttribute('data-informes-open-animal');
        if (animalId) {
          openAnimalFicha(animalId);
        }
      }
    };

    boundChangeHandler = (e) => {
      if (e.target && e.target.id === 'informes-bajas-tipo') {
        state.bajasTipo = e.target.value || 'Todos';
        renderContentInPlace();
      }
    };

    outlet.addEventListener('click', boundClickHandler);
    outlet.addEventListener('change', boundChangeHandler);
  }

  function teardown() {
    detachOutletListeners();
    if (printCooldownTimer) {
      clearTimeout(printCooldownTimer);
      printCooldownTimer = null;
    }
    boundOutlet = null;
    state.isMounted = false;
    state.loading = false;
    state.isExporting = false;
    state.isPrinting = false;
    loadSeq += 1;
  }

  function parseHash(rawHash) {
    if (rawHash === 'reportes-ica' || rawHash === 'informes') {
      return { view: 'reportes-ica', params: {} };
    }
    return null;
  }

  global.CG_INFORMES = Object.freeze({
    id: 'informes',
    SUBTABS,
    STANDARD_CATEGORIES,
    STANDARD_BAJA_TYPES,
    INCOMPLETOS_FIELDS,
    match,
    init,
    bootstrap: () => Promise.resolve(),
    onBeforeEnter,
    onAfterDataSync,
    renderView,
    bindViewEvents,
    teardown,
    hasUnsavedChanges: () => false,
    parseHash,
    // Funciones puras exportadas para verificación
    getTodayLocalISO,
    parseLocalDateParts,
    addCalendarDays,
    calculateCompletedMonthsLocal,
    computeCensoICA,
    computePorLote,
    computeBajas,
    computeIncompletos,
    escapeCsvCell,
    buildCsvString
  });
})(typeof window !== 'undefined' ? window : globalThis);
