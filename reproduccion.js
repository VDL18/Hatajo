/**
 * Hatajo (Control Ganadero) — Módulo Reproducción (envoltorio mínimo para Termo)
 * Cero dependencias externas · ES6+ estándar · Rutas estrictamente relativas
 */
(function (global) {
  'use strict';

  const TERMO = global.CG_TERMO;
  if (!TERMO) {
    throw new Error('El módulo de termo (CG_TERMO) no está disponible para Reproducción.');
  }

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

  function init(hostApi) {
    if (hostApi && typeof hostApi === 'object') {
      host = Object.assign({}, host, hostApi);
    }
    if (typeof TERMO.init === 'function') {
      TERMO.init(hostApi);
    }
  }

  function match(viewName) {
    return viewName === 'repro-termo';
  }

  function renderView(_viewName, params, outletArg) {
    const outlet = outletArg || (typeof document !== 'undefined' ? document.getElementById('view-outlet') : null);
    if (!outlet) return;

    outlet.innerHTML = `
      <div class="ficha-tabs-wrap repro-tabs-wrap">
        <div class="ficha-tabs" role="tablist" aria-label="Secciones de Reproducción">
          <button
            type="button"
            id="repro-tab-termo"
            class="ficha-tab is-active"
            role="tab"
            aria-selected="true"
            aria-controls="repro-tab-panel"
          >
            Termo
          </button>
        </div>
      </div>
      <div id="repro-tab-panel" role="tabpanel" aria-labelledby="repro-tab-termo"></div>
    `;

    const panelEl = outlet.querySelector('#repro-tab-panel');
    if (panelEl && typeof TERMO.renderInto === 'function') {
      TERMO.renderInto(panelEl, params);
    }
  }

  function bindViewEvents(_viewName, params, outletArg) {
    const outlet = outletArg || (typeof document !== 'undefined' ? document.getElementById('view-outlet') : null);
    if (!outlet) return;
    const panelEl = outlet.querySelector('#repro-tab-panel');
    if (panelEl && typeof TERMO.bindEvents === 'function') {
      TERMO.bindEvents(panelEl, params);
    }
  }

  function parseHash(rawHash) {
    if (rawHash === 'repro' || rawHash === 'repro-termo') {
      return { view: 'repro-termo', params: {} };
    }
    return null;
  }

  global.CG_REPRODUCCION = Object.freeze({
    id: 'reproduccion',
    match,
    init,
    bootstrap: () => TERMO.bootstrap(),
    onAfterDataSync: () => TERMO.onAfterDataSync(),
    onBeforeEnter: (viewName, params, options) => {
      if (typeof TERMO.onBeforeEnter === 'function') {
        TERMO.onBeforeEnter(viewName, params, options);
      }
    },
    renderView,
    bindViewEvents,
    teardown: (nextViewName) => TERMO.teardown(nextViewName),
    hasUnsavedChanges: () => TERMO.hasUnsavedChanges(),
    discardUnsavedChanges: () => TERMO.discardUnsavedChanges(),
    parseHash
  });
})(typeof window !== 'undefined' ? window : globalThis);
