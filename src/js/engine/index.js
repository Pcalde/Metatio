// ══════════════════════════════════════════════════════════════════════════
//  FAÇADE DEL MOTOR — src/js/engine/index.js   (FASE 2: ENLAZADO)
//
//  ÚNICO archivo de engine/ que lee estado global (state.js, types.js,
//  config.js). Cada llamada construye un `ctx` plano y se lo inyecta a
//  EngineCore (optimizador.js, encapsulado en IIFE: sus `schema`,
//  `respuestas`, `mcUseEmpiricalProb`… son variables privadas del motor).
//
//  Orden de carga: config → shared/format → … → engine/probabilidades →
//  engine/optimizador → engine/index → ui/consensusView.
// ══════════════════════════════════════════════════════════════════════════
(function (root) {
  const Core = root.EngineCore, Prob = root.EngineProb;
  const overrides = {};

  // Lectura única del mundo exterior → objeto plano.
  function snapshot() {
    const cr = typeof root.getControlRoomProjection === 'function' ? root.getControlRoomProjection() : null;
    const baseRows = cr ? cr.respuestas : respuestas;
    const baseReg = cr ? cr.respondentes : respondentes;
    return {
      schema,
      respuestas: typeof censusAnswerRows === 'function' ? censusAnswerRows(baseRows) : baseRows,
      respondentes: baseReg,
      ausencias: typeof censusAbsences === 'function' ? censusAbsences() : ausencias,
      decisiones:typeof decisionesActuales==='function'?decisionesActuales():{},
      attendanceEnabled: typeof asistenciaActiva==='undefined' || asistenciaActiva,
      lastHorariosRange: (typeof lastHorariosRange !== 'undefined') ? lastHorariosRange : null,
      weightByProb: overrides.weightByProb ?? weightByProb,
      mcEmpirico:   overrides.mcEmpirico   ?? mcUseEmpiricalProb,
      params: Object.assign({}, ENGINE_PARAMS,
        overrides.umbralHoraSolape != null ? { UMBRAL_HORA_SOLAPE: overrides.umbralHoraSolape } : {}),
    };
  }
  const withCtx = fn => { Core.configure(snapshot()); return fn(); };

  const Engine = {
    configure(o = {}) { Object.assign(overrides, o); },

    run() {
      return withCtx(() => {
        const cr = typeof root.getControlRoomProjection === 'function' ? root.getControlRoomProjection() : null;
        const baseRows = cr ? cr.respuestas : respuestas;
        const baseReg = cr ? cr.respondentes : respondentes;
        const model = Core.buildModelData();
        const { soluciones, diagnosticos, estado, motivo, ranking } = Core.ejecutarMotorFactibilidad(model);
        const topo = Core.computeTopologyAndSensitivity(model, soluciones);
        return { model, soluciones, diagnosticos, topo, estado, motivo, ranking, estudios: root.DecisionModel.studies(schema,baseRows,baseReg), probabilidades: model.probGlobal || {} };
      });
    },

    // Explicit, isolated projection. Never changes the live questionnaire.
    runScoped(questions, rows, registered = respondentes, options = {}) {
      const original = snapshot();
      const qs = questions.map(q => { const config={...q.config}; delete config.mostrarSi; delete config.seccion; return {...q,config}; });
      const ctx = {...original, schema:qs, respuestas:typeof censusAnswerRows==='function'?censusAnswerRows(rows):rows, respondentes:registered,
        mcEmpirico: options.mcEmpirico ?? original.mcEmpirico,params:{...original.params,...(options.quorum!=null?{QUORUM:options.quorum}:{}),...(options.params||{})}};
      Core.configure(ctx);
      try {
        const model=Core.buildModelData();
        const {soluciones,diagnosticos,estado,motivo,ranking}=Core.ejecutarMotorFactibilidad(model);
        return {model,soluciones,diagnosticos,estado,motivo,ranking,topo:Core.computeTopologyAndSensitivity(model,soluciones)};
      } finally { Core.configure(original); }
    },

    evaluarProbabilidad(qOrId, filtroNombres = null) {
      return withCtx(() => {
        const q = typeof qOrId === 'object' ? qOrId : (schema || []).find(x => x.id === qOrId);
        if (!q) return null;
        const model = Core.buildModelData();
        const sub = Array.isArray(filtroNombres)
          ? model.viajeros.filter(v => filtroNombres.includes(v.nombre)) : model.viajeros;
        return Core.evaluarCatalogoProbabilidad(q, sub);
      });
    },

    recomputeForQ(qid) {
      const q = (schema || []).find(x => x.id === qid);
      if (q && q.tipo === 'probabilidad-opcion') {
        if (typeof root.refreshProbabilidadCards === 'function') root.refreshProbabilidadCards();
        return this.evaluarProbabilidad(q);
      }
      if (q && q.tipo === 'radio' && typeof root.refreshTransportCards === 'function') root.refreshTransportCards();
      return this.run();
    },
  };
  root.Engine = Engine;

  // ── Nombres globales heredados (los usan ui/, mapa.js, secciones.js) ─────
  root.buildModelData              = () => withCtx(() => Core.buildModelData());
  root.ejecutarMotorFactibilidad   = m => withCtx(() => Core.ejecutarMotorFactibilidad(m));
  root.computeTopologyAndSensitivity = (m, s) => Core.computeTopologyAndSensitivity(m, s);
  root.evaluarCatalogoProbabilidad = (q, v, incluirDeriva = false) => withCtx(() => Core.evaluarCatalogoProbabilidad(q, v, incluirDeriva));
  root.getEffectiveProb = n => {
    if (typeof asistenciaActiva !== 'undefined' && !asistenciaActiva) return 1;
    const cr = typeof root.getControlRoomProjection === 'function' ? root.getControlRoomProjection() : null;
    return Prob.efectiva(n, cr ? cr.respondentes : respondentes, typeof censusAbsences === 'function' ? censusAbsences() : ausencias);
  };
  root.userWeight = n => {
    if (typeof asistenciaActiva !== 'undefined' && !asistenciaActiva) return 1;
    const cr = typeof root.getControlRoomProjection === 'function' ? root.getControlRoomProjection() : null;
    return Prob.peso(n, cr ? cr.respondentes : respondentes, typeof censusAbsences === 'function' ? censusAbsences() : ausencias, weightByProb);
  };
})(typeof window !== 'undefined' ? window : globalThis);