// ══════════════════════════════════════════════════════════════════════════
//  CUESTIONARIO POR SECCIONES (js/secciones.js)
//  Sustituye al antiguo «modo asistente» de wizard.js: el cuestionario es
//  SIEMPRE por secciones (una visible cada vez), sin interruptor.
//
//   · Raíl de secciones a la izquierda (número, título completo en hasta
//     2 líneas, estado ✓ respondida / ● actual / ○ pendiente / ∅ no aplica).
//   · En pantallas <760 px el raíl pasa a chips horizontales con scroll.
//   · Barra inferior fija: ← Anterior · «n de N» · Siguiente → · Enviar.
//   · Condiciones de visibilidad por pregunta: q.config.mostrarSi =
//     {qid, op: 'incluye'|'igual'|'alguno', valor, no?}. Se evalúan sobre el
//     BORRADOR (readState()), sobre cualquier pregunta compatible
//     siempre que no se introduzcan ciclos en las dependencias. Las ocultas se conservan en el borrador pero se
//     excluyen del envío (collectAnswers).
//   · Panel «Ver qué responde el grupo» bajo cada sección, plegado según el
//     ajuste global persistido en localStorage (visible | plegado | esperar).
//
//  Módulo con funciones EXPLÍCITAS llamado desde main.js y enterSurvey():
//  nada de monkeypatching de renderAllQuestions. Cárgalo en index.html
//  después de reformulario.js y antes de auth.js.
//  Requiere: state.js, questions.js, answers.js, reformulario.js, types.js.
// ══════════════════════════════════════════════════════════════════════════

var SEC_LS_GROUPINFO = 'cuestionador_groupinfo_v1'; // 'visible' | 'plegado' | 'esperar'
var SEC_ESTADO = { idx: 0 };                        // índice (sobre schema) de la pregunta activa
var _prevVisibleQids = null;
var _prevVisibleSecs = null;

// ── MODELO DE SECCIONES ─────────────────────────────────────────────────────
// El raíl agrupa las preguntas por q.config.seccion. Las preguntas sin sección
// forman una sección implícita con su propio título; si varias comparten el
// mismo título, todas juntas forman UNA sección. Una pregunta marcada con
// config.esEncabezado define siempre una sección propia (aunque no tenga
// respuestas): es la «tarjeta marca» que crea el botón «+ Nueva sección».
function _secNormNombre(s) { return String(s || '').trim().toLowerCase(); }

function seccionesDelEsquema() {
  const secs = [];
  const byName = Object.create(null);
  schema.forEach((q, i) => {
    const cfg = q.config || {};
    let nombre = String(cfg.seccion || '').trim();
    if (cfg.esEncabezado && !nombre) nombre = q.label;
    let sec = null;
    if (nombre) {
      const key = _secNormNombre(nombre);
      sec = byName[key];
      if (!sec) {
        sec = { nombre, titulo: nombre, encabezadoIdx: -1, items: [] };
        byName[key] = sec;
        secs.push(sec);
      }
    } else {
      sec = { nombre: '', titulo: q.label, encabezadoIdx: -1, items: [] };
      secs.push(sec);
    }
    if (cfg.esEncabezado && sec.encabezadoIdx < 0) sec.encabezadoIdx = i;
    sec.items.push({ q, i });
  });
  return secs;
}

// Preguntas visibles de una sección (excluye la tarjeta «marca» del raíl).
function _secItemsVisibles(sec, answers) {
  return sec.items.filter(it => !(it.q.config && it.q.config.esEncabezado) && esVisible(it.q, answers));
}

// Sección (objeto) a la que pertenece la pregunta en schema[idx].
function _secDeIdx(idx, secs) {
  const q = schema[idx];
  if (!q) return null;
  const cfg = q.config || {};
  const own = !!cfg.esEncabezado;
  const nombre = String(cfg.seccion || (own ? q.label : '')).trim();
  const key = _secNormNombre(nombre);
  return (secs || seccionesDelEsquema()).find(s =>
    s.encabezadoIdx === idx ||
    (key && _secNormNombre(s.nombre) === key) ||
    (!key && s.items.some(it => it.i === idx))) || null;
}

function _secNoAplica(sec, answers) {
  if (_secOculta(sec, answers)) return true;
  const tienePreguntas = sec.items.some(it => !(it.q.config && it.q.config.esEncabezado));
  return tienePreguntas && _secItemsVisibles(sec, answers).length === 0;
}

// Índice de la primera pregunta visible de una sección (o -1).
function _secPrimeraVisible(sec, answers) {
  if (_secNoAplica(sec, answers)) return -1;          // ← antes solo _secOculta
  const vis = _secItemsVisibles(sec, answers);
  if (vis.length) return vis[0].i;
  if (sec.encabezadoIdx >= 0) return sec.encabezadoIdx;
  return sec.items.length ? sec.items[0].i : -1;
}

// ── Ajuste global de la información del grupo ───────────────────────────────
function getGroupInfoMode() {
  let m = null;
  try { m = localStorage.getItem(SEC_LS_GROUPINFO); } catch (e) {}
  return ['visible', 'plegado', 'esperar'].includes(m) ? m : 'plegado';
}
function setGroupInfoMode(mode) {
  if (!['visible', 'plegado', 'esperar'].includes(mode)) mode = 'plegado';
  try { localStorage.setItem(SEC_LS_GROUPINFO, mode); } catch (e) {}
  document.querySelectorAll('#sec-groupinfo-mode, .sec-groupinfo-select').forEach(s => {
    if (s.value !== mode) s.value = mode;
  });
  refreshSecciones();
}

// El botón de envío vive en la barra inferior (#sec-submit); #btn-generate se
// mantiene sincronizado para que todo lo existente (bindSubmit, estados) siga
// funcionando sin duplicar lógica.
function syncSubmitBar() {
  const btn = $('btn-generate'), bar = $('sec-submit');
  if (!btn || !bar) return;
  bar.textContent = btn.textContent;
  bar.disabled = btn.disabled;
  bar.classList.toggle('up-to-date', btn.classList.contains('up-to-date'));
}

// ── Editor de condiciones («mostrar si…») ───────────────────────────────────
// El orden visual no determina las dependencias. El grafo incluye tanto las
// reglas propias como la dependencia de cada pregunta respecto de su sección.
function operadoresCondicion(q) {
  if (!q || q.config?.esEncabezado) return [];
  if (q.tipo === 'radio') return ['igual'];
  if (['voto-ponderado','checkbox','casas','probabilidad-opcion'].includes(q.tipo)) return ['incluye','alguno'];
  return [];
}
function reglasCondicion(raw) {
  if (Array.isArray(raw)) return raw.filter(r=>r?.qid);
  if (Array.isArray(raw?.rules)) return raw.rules.filter(r=>r?.qid);
  return raw?.qid ? [raw] : [];
}
function dependenciasCondicion(q, arr) {
  const cfg=q?.config||{};
  const deps=reglasCondicion(cfg.mostrarSi).map(r=>r.qid);
  if (!cfg.esEncabezado && cfg.seccion) {
    const h=arr.find(x=>x.config?.esEncabezado && _secNormNombre(x.config.seccion||x.label)===_secNormNombre(cfg.seccion));
    if(h) deps.push(h.id);
  }
  return deps;
}
function condicionDependeDe(arr, qid, depOn) {
  const stack=[qid], seen=new Set();
  while(stack.length){
    const id=stack.pop();
    if(id===depOn)return true;
    if(seen.has(id))continue;
    seen.add(id);
    const q=arr.find(x=>x.id===id);
    if(q)stack.push(...dependenciasCondicion(q,arr));
  }
  return false;
}
function cicloCondicion(arr, qid) {
  const q=arr.find(x=>x.id===qid);
  return !!q && dependenciasCondicion(q,arr).some(id=>condicionDependeDe(arr,id,qid));
}
function fuentesCondicion(arr, currentQid, beforeIdx) {
  return arr.filter(q=>q.id!==currentQid && operadoresCondicion(q).length &&
    (q.opciones||[]).some(o=>optVal(q,o)) &&
    (!currentQid || !condicionDependeDe(arr,q.id,currentQid)));
}
function buildCondEditor(host, schemaArr, currentQid, initial, beforeIdx) {
  host.innerHTML = '';
  const cur = initial && typeof initial === 'object' ? initial : null;
  const compound=cur&&!cur.qid&&reglasCondicion(cur).length>0;

  const lbl = document.createElement('label');
  lbl.className = 'cond-editor-title';
  lbl.innerHTML = '<i class="fa-solid fa-code-branch" aria-hidden="true"></i> Mostrar solo si… <span class="cond-hint">(opcional — deja «Sin condición» para mostrar siempre)</span>';

  const grid = div('cond-editor-grid');
  const selQ = document.createElement('select'); selQ.className = 'cond-q';
  const selNeg = document.createElement('select'); selNeg.className = 'cond-neg';
  selNeg.innerHTML = '<option value="">cuando SÍ</option><option value="1">cuando NO</option>';
  const selOp = document.createElement('select'); selOp.className = 'cond-op';
  const valHost = div('cond-val-host');
  const selVal = document.createElement('select'); selVal.className = 'cond-val';
  const chipBox = div('cond-val-chips');
  chipBox.style.display = 'none';
  valHost.append(selVal, chipBox);

  const candidates = fuentesCondicion(schemaArr, currentQid, beforeIdx);
  const note = document.createElement('small');
  note.className = 'cond-hint';
  const targetIdx=beforeIdx ?? schemaArr.findIndex(q=>q.id===currentQid);
  const refreshNote=()=>{
    const src=schemaArr.find(q=>q.id===selQ.value);
    if(!candidates.length) note.textContent='No hay preguntas con opciones compatibles que no generen una dependencia circular.';
    else if(src && targetIdx>=0 && schemaArr.indexOf(src)>=targetIdx) note.textContent='La pregunta de origen está después. Cambia la posición o usa «Reordenar secciones y preguntas» antes de guardar.';
    else if(cur?.qid && !candidates.some(q=>q.id===cur.qid)) note.textContent='La condición anterior no está disponible: comprueba si genera un ciclo o si se eliminó su origen.';
    else note.textContent='Puedes usar preguntas de cualquier sección, siempre que no formen un ciclo.';
  };
  if (cur?.no) selNeg.value = '1';

  const fillQ = () => {
    selQ.innerHTML = '<option value="">Sin condición</option>' + (compound?'<option value="__compound__">Conservar condiciones múltiples (editar en el mapa)</option>':'') +
      candidates.map(q => `<option value="${esc(q.id)}">${esc(q.config?.seccion ? q.config.seccion + " · " + q.label : q.label)}</option>`).join('');
    if(compound)selQ.value="__compound__";
    else if (cur && cur.qid && candidates.some(q => q.id === cur.qid)) selQ.value = cur.qid;
  };
  // 'alguno' admite una lista de valores; aquí se representa con chips clicables.
  const fillOps = q => {
    const ops = operadoresCondicion(q);
    if (q?.tipo === 'voto-ponderado' && cur?.qid === q.id && cur.op === 'igual') ops.push('igual');
    selOp.innerHTML = ops.map(o => `<option value="${o}">${
      q?.tipo === 'probabilidad-opcion' ? (o === 'alguno' ? 'probabilidad ≥ 50 % en alguna de…' : 'probabilidad ≥ 50 % en') : q?.tipo === 'voto-ponderado' && o !== 'igual' ? (o === 'alguno' ? 'puntos positivos en alguna de…' : 'puntos positivos en') : o === 'incluye' ? 'incluye la opción' : o === 'alguno' ? 'incluye cualquiera de…' : 'es exactamente'}</option>`).join('');
    if (cur && q && cur.qid === q.id && ops.includes(cur.op)) selOp.value = cur.op;
  };
  const optValsOf = q => (q?.opciones || []).map(op => normalizeOption(q, op)).filter(o => o.key);
  const fillVals = q => {
    const vals = optValsOf(q);
    const multi = selOp.value === 'alguno';
    const curList = (cur && q && cur.qid === q.id)
      ? (Array.isArray(cur.valor) ? cur.valor : [cur.valor]).map(String)
      : [];
    selVal.style.display = multi ? 'none' : '';
    chipBox.style.display = multi ? 'flex' : 'none';
    if (multi) {
      chipBox.replaceChildren();
      if (!vals.length) {
        chipBox.textContent = '(esta pregunta no tiene opciones aún)';
      } else {
        vals.forEach(v => {
          const lbl = document.createElement('label');
          lbl.className = 'cond-val-chip';
          const chk = document.createElement('input');
          chk.type = 'checkbox';
          chk.value = v.key;
          chk.checked = curList.includes(v.key);
          lbl.append(chk, document.createTextNode(v.label));
          chipBox.appendChild(lbl);
        });
      }
    } else {
      selVal.multiple = false;
      selVal.size = 1;
      selVal.innerHTML = vals.length
        ? vals.map(v => `<option value="${esc(v.key)}">${esc(v.label)}</option>`).join('')
        : '<option value="">(esta pregunta no tiene opciones aún)</option>';
      if (curList.length) {
        [...selVal.options].forEach(o => { o.selected = curList.includes(o.value); });
      }
    }
  };

  const sync = () => {
    const q = candidates.find(x => x.id === selQ.value) || null;
    const on = !!q;
    selOp.disabled = selVal.disabled = selNeg.disabled = !on;
    valHost.style.display = on ? '' : 'none';
    fillOps(q); fillVals(q); refreshNote();
  };
  selQ.addEventListener('change', sync);
  selOp.addEventListener('change', () => {
    const q = candidates.find(x => x.id === selQ.value) || null;
    if (q) fillVals(q);
  });
  fillQ(); sync();

  grid.append(selQ, selNeg, selOp, valHost);
  host.append(lbl, grid, note);
  return {
    read() {
      if (selQ.value==="__compound__")return cur;
      if (!selQ.value) return null;
      const multi = selOp.value === 'alguno';
      const valor = multi
        ? [...chipBox.querySelectorAll('input[type=checkbox]:checked')].map(o => o.value).filter(Boolean)
        : selVal.value;
      if (multi && !valor.length) return null; // «alguno» sin valores = sin condición
      if (!multi && !valor) return null;       // pregunta sin opciones aún
      const out = { qid: selQ.value, op: selOp.value || 'incluye', valor };
      if (selNeg.value === '1') out.no = true;
      return out;
    },
    selectIf(qid) { if ([...selQ.options].some(o => o.value === qid)) { selQ.value = qid; sync(); } },
  };
}

// Valida una condición contra el grafo real, no contra la posición visual.
function validarMostrarSi(cond, schemaArr, selfId, beforeIdx) {
  if (!cond) return null;
  if(!cond.qid){for(const r of reglasCondicion(cond)){const err=validarMostrarSi(r,schemaArr,selfId,beforeIdx);if(err)return err;}return null;}
  const src = schemaArr.find(q => q.id === cond.qid);
  if (!src) return 'La pregunta de la condición ya no existe.';
  if (condicionDependeDe(schemaArr,src.id,selfId)) return `«${src.label}» generaría una dependencia circular.`;
  if (!operadoresCondicion(src).length) return 'La pregunta de origen debe admitir opciones de selección, puntos, probabilidades o alojamientos.';
  if (!operadoresCondicion(src).includes(cond.op) && !(src.tipo === 'voto-ponderado' && cond.op === 'igual')) return 'Operador incompatible con la pregunta de origen.';
  const vals = (src.opciones || []).map(op => optVal(src, op));
  const list = Array.isArray(cond.valor) ? cond.valor : [cond.valor];
  if (!list.length) return 'Elige al menos un valor para la condición.';
  for (const v of list) if (!vals.includes(String(v))) return `El valor «${v}» no es una opción válida de «${src.label}».`;
  return null;
}

// ── Visibilidad condicional ─────────────────────────────────────────────────
// Evalúa una respuesta cruda contra la condición. Soporta checkbox/casas
// (array), voto-ponderado (dict; "incluye" ⇒ puntos > 0, "igual" ⇒ el punto
// exacto) y radio (string u objeto {estado}). `valor` puede ser un valor
// suelto o una lista (operador 'alguno').
function _condMatch(raw, op, valor, tipoFuente = null) {
  const list = (Array.isArray(valor) ? valor : [valor]).map(String);
  if (raw == null) return false;

  // Preguntas probabilísticas: raw = { optKey: p ∈ [0,1] }
  // Interpretación: "incluye/igual/alguno X" ⇔ p(X) >= UMBRAL_PROB_VOTO
  if (_esRawProbabilidad(raw, tipoFuente)) {
    return list.some(k => Number(raw[k] ?? 0) >= UMBRAL_PROB_VOTO);
  }

  switch (op) {
    case 'igual':
      if (Array.isArray(raw)) return raw.some(v => list.includes(String(v && typeof v === 'object' ? v.nombre : v)));
      if (typeof raw === 'object') {
        if ('estado' in raw) return list.includes(String(raw.estado));
        // voto-ponderado: la puntuación de alguna opción coincide exactamente
        return Object.entries(raw).some(([k, s]) => list.includes(k) && Number(s) === Number(list[0]));
      }
      return list.includes(String(raw));
    case 'alguno':
      if (Array.isArray(raw)) return raw.some(r => list.includes(String(r && typeof r === 'object' ? r.nombre : r)));
      if (typeof raw === 'object') {
        if ('estado' in raw) return list.includes(String(raw.estado));
        const dict = normPond(raw);
        return list.some(k => Number(dict[k]) > 0);
      }
      return list.includes(String(raw));
    case 'incluye':
    default:
      if (Array.isArray(raw)) return raw.some(v => list.includes(String(v && typeof v === 'object' ? v.nombre : v)));
      if (typeof raw === 'object') {
        if ('estado' in raw) return list.includes(String(raw.estado));
        return list.some(k => Number(raw[k]) > 0); // voto-ponderado: puntuación > 0
      }
      return list.includes(String(raw));
  }
}

function _condDeSeccion(q) {
  const cfg = (q && q.config) || {};
  if (cfg.esEncabezado || !cfg.seccion) return null;
  const h = secHeaderPara(cfg.seccion);
  return (h && reglasCondicion(h.config?.mostrarSi).length) ? h : null;
}

// ¿Visible según su condición y el borrador de respuestas actual?
// Las cadenas circulares o condiciones rotas se tratan como "visible"
// (fallback seguro: no ocultar contenido por un error de datos).
function esVisible(q, answers) {
  if(!q)return true;
  return DecisionModel.applicability(q,{values:answers||readState().answers},schema)===1;
}

// Motivo legible por el que una pregunta está oculta (o '' si es visible).
function secRazonOculta(q, answers) {
  const cond = q && q.config && q.config.mostrarSi;
  if(cond&&!cond.qid&&reglasCondicion(cond).length)return 'porque no se cumplen sus condiciones de acceso';
  if (!cond || !cond.qid) return '';
  const st = answers || readState().answers;
  const src = schema.find(x => x.id === cond.qid);
  if (!src) return 'la pregunta de su condición ya no existe';
  if (!esVisible(src, st)) return `porque «${src.label}» tampoco aplica`;
  const rawList = Array.isArray(cond.valor) ? cond.valor : [cond.valor];
  const valTxt = rawList.map(v => {
    const op = (src.opciones || []).find(o => optVal(src, o) === String(v));
    return op ? normalizeOption(src, op).label : String(v);
  }).join(' / ');
  if (cond.no) return `porque «${src.label}» ${cond.op === 'igual' ? 'es' : 'incluye'} «${valTxt}»`;
  return `porque «${src.label}» ${cond.op === 'igual' ? 'no es' : 'no incluye'} «${valTxt}»`;
}

// Avisa a las tarjetas ACTIVAS (las visibles en pantalla) de que sus respuestas
// no se enviarán (están ocultas por condición). Se re-evalúa en cada cambio
// vía refreshSecciones().
function updateHiddenNotice() {
  const container = $('questions-container');
  if (!container) return;
  [...container.querySelectorAll(':scope > .card[data-qid]')].forEach(card => {
    card.querySelectorAll('.sec-hidden-notice').forEach(n => n.remove());
  });
  // La sección activa puede contener VARIAS preguntas ocultas: el aviso debe
  // pintarse en todas las que estén en pantalla (antes solo se ponía en la del
  // índice activo y las demás quedaban sin explicación).
  const st = readState().answers;
  const cur = _secDeIdx(SEC_ESTADO.idx, seccionesDelEsquema());
  const targets = cur ? _secItemsVisibles(cur, st).map(it => it.q) : [];
  if (!targets.some(q => !esVisible(q, st))) {
    const q = schema[SEC_ESTADO.idx];
    if (q && !esVisible(q, st)) targets.push(q);
  }
  targets.forEach(q => {
    if (esVisible(q, st)) return;
    const card = cardFor(q.id);
    if (!card || card.querySelector('.sec-hidden-notice')) return;
    const n = div('sec-hidden-notice');
    n.innerHTML = '<i class="fa-solid fa-eye-slash" aria-hidden="true"></i> <b>No aplica</b> con tus respuestas actuales ' +
      esc(secRazonOculta(q, st)) + '. Tus cambios se guardan, pero no se envían al grupo.';
    const controls = card.querySelector('.options-list');
    if (controls && controls.parentElement === card) card.insertBefore(n, controls);
    else card.appendChild(n);
  });
}

// Preguntas visibles (referencias reales de `schema`, con su índice original).
function visibleQuestions() {
  let st = null;
  const getSt = () => st || (st = readState());
  const out = [];
  schema.forEach((q, i) => {
    if (esVisible(q, getSt().answers)) out.push({ q, i });
  });
  return out;
}

// ¿Tiene la pregunta una condición «mostrarSi» (aunque esté rota)? Sirve para
// distinguir en el reformulario «no aplica con tus respuestas» de «sin datos».
function tieneCondicion(q) {
  return !!(q && reglasCondicion(q.config?.mostrarSi).length);
}

// ── Ayudas de sección reutilizadas por questions.js / forms.js ──────────────
// Lista de nombres de sección existentes en el esquema (para poblar los
// desplegables «Sección» del editor de preguntas y del formulario alta).
function nombresDeSecciones() {
  const out = [];
  seccionesDelEsquema().forEach(s => { if (s.nombre) out.push(s.nombre); });
  return out;
}

// Tarjeta «marca» (config.esEncabezado) de una sección, o null.
function secHeaderPara(nombre) {
  const key = _secNormNombre(nombre);
  if (!key) return null;
  return schema.find(q => q.config && q.config.esEncabezado &&
    _secNormNombre(q.config.seccion || q.label) === key) || null;
}

// ¿Es la última sección NAVEGABLE del esquema? Las secciones «no aplican»
// (_secOculta: su marca tiene una condición sin cumplir, o no tienen ninguna
// pregunta visible) quedan tachadas en el raíl y no son accesibles; si la
// tarjeta de ausencias se anclara a secs[secs.length-1] y esa última fuese
// una de ellas, nadie podría llegar nunca a ella. Por eso el cierre del
// cuestionario se ancla siempre a la última sección REALMENTE visitable.
function _esUltimaSecionNavegable(sec, secs, answers) {
  const st = answers || readState().answers;
  for (let i = secs.length - 1; i >= 0; i--) {
    if (_secPrimeraVisible(secs[i], st) >= 0) return secs[i] === sec;
  }
  // Ninguna sección navegable: nada es «la última» (se muestra todo).
  return false;
}

// Índice de la primera pregunta visible de una sección (acepta objeto o nombre).
// Envuelve _secPrimeraVisible para uso desde forms.js (lista de gestión).
function secPrimeraVisibleDe(secOrNombre, answers) {
  const st = answers || readState().answers;
  let sec = secOrNombre;
  if (typeof sec === 'string') {
    const key = _secNormNombre(sec);
    sec = seccionesDelEsquema().find(s => _secNormNombre(s.nombre) === key);
  }
  return sec ? _secPrimeraVisible(sec, st) : -1;
}

// Inserta `card` en el contenedor justo después de la tarjeta de `beforeQ`
// (o al principio si no hay referencia). Mantiene DOM y esquema alineados:
// polling/syncSchemaToDOM solo añaden/quitan tarjetas, nunca las reubican,
// así que el orden visual depende exclusivamente de estas inserciones.
function insertCardTras(card, beforeQ) {
  const cont = $('questions-container');
  if (!cont || !card) return;
  const beforeEl = beforeQ ? cardFor(beforeQ.id) : null;
  if (beforeEl && beforeEl.parentElement === cont) beforeEl.after(card);
  else cont.appendChild(card);
}

// Navegar a la sección por nombre ('' = sin sección / primera suelta).
function goToSectionDeNombre(nombre) {
  const secs = seccionesDelEsquema();
  const key = _secNormNombre(nombre);
  const sec = key ? secs.find(s => _secNormNombre(s.nombre) === key) : null;
  if (sec) {
    const idx = _secPrimeraVisible(sec, readState().answers);
    if (idx >= 0) { goToSection(idx); return; }
  }
  if (!nombre) {
    // «Sin sección»: ir a la primera pregunta suelta del esquema.
    const i = schema.findIndex(q => !(q.config && q.config.seccion));
    if (i >= 0) { goToSection(i); return; }
  }
  refreshSecciones();
}

// IDs de preguntas ocultas según un borrador de respuestas. Con `draft` se
// evalúa sobre ese objeto; sin él, sobre el estado actual del formulario.
function hiddenQuestionIds(draft) {
  const st = draft && draft.answers ? draft : { answers: draft || readState().answers };
  const out = new Set();
  schema.forEach(q => { if (!esVisible(q, st.answers)) out.add(q.id); });
  return out;
}

// ── Render del cuestionario por secciones (llamado desde main.js) ───────────
// No reescribe renderAllQuestions: la llama primero (composición explícita) y
// después aplica paginación, raíl, barra y paneles de estadísticas.
function renderSecciones() {
  _prevVisibleQids = null;
  _prevVisibleSecs = null;
  renderAllQuestions();
  decorateSectionStats();
  applySectionPaging();
}

// Clampa el índice a una posición válida (preferentemente visible).
function secClampIndex() {
  const n = Math.max(1, schema.length);
  SEC_ESTADO.idx = Math.min(Math.max(SEC_ESTADO.idx | 0, 0), n - 1);
  const visIds = new Set(visibleQuestions().map(v => v.q.id));
  if (!visIds.has(schema[SEC_ESTADO.idx] && schema[SEC_ESTADO.idx].id)) {
    for (let d = 1; d < n; d++) {
      for (const cand of [SEC_ESTADO.idx - d, SEC_ESTADO.idx + d]) {
        if (cand >= 0 && cand < n && visIds.has(schema[cand] && schema[cand].id)) {
          SEC_ESTADO.idx = cand; d = n; break;
        }
      }
    }
  }
}

function goToSection(i, focusQid = null) {
  SEC_ESTADO.idx = i;
  secClampIndex();
  applySectionPaging();
  renderRail();
  renderBottomBar();
  if (focusQid) {
    setTimeout(() => {
      const card = cardFor(focusQid);
      if (card) {
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        card.classList.remove('card-focus-pulse');
        void card.offsetWidth;
        card.classList.add('card-focus-pulse');
      }
    }, 40);
  } else {
    setTimeout(() => window.scrollTo({ top: 0, behavior: 'smooth' }), 40);
  }
}

function nextSection() {
  const secs = seccionesDelEsquema();
  const cur = _secDeIdx(SEC_ESTADO.idx, secs);
  const ci = cur ? secs.indexOf(cur) : -1;
  const st = readState().answers;
  for (let d = 1; d < secs.length; d++) {
    const cand = secs[ci + d];
    if (!cand) continue;
    const idx = _secPrimeraVisible(cand, st);
    if (idx >= 0) { goToSection(idx); return; }
  }
  showStatus('Has revisado todas las secciones. Pulsa «Enviar» para sincronizar con el grupo.', 'ok', 5000);
}
function prevSection() {
  const secs = seccionesDelEsquema();
  const cur = _secDeIdx(SEC_ESTADO.idx, secs);
  const ci = cur ? secs.indexOf(cur) : -1;
  const st = readState().answers;
  for (let d = ci - 1; d >= 0; d--) {
    const idx = _secPrimeraVisible(secs[d], st);
    if (idx >= 0) { goToSection(idx); return; }
  }
}

// Tarjetas meta: estimación personal y participantes en la primera página;
// predicciones sobre los demás en la última página navegable.
function _applyMetaCardVisibility(cur, secs, answers) {
  const st = answers || readState().answers;
  let firstNav = null, lastNav = null;
  for (const s of secs) { if (_secPrimeraVisible(s, st) >= 0) { if (!firstNav) firstNav = s; lastNav = s; } }
  const hasNav = !!lastNav;
  const isFirstSec = !hasNav || cur === firstNav;
  const isLastSec  = !hasNav || cur === lastNav;
  const acc = $('survey-meta-accordion');
  if (acc) acc.style.display = isFirstSec ? '' : 'none';
  const propia = $('asistencia-propia-card');
  if (propia) {
    const show = asistenciaActiva;
    propia.hidden = !show;
    if (show) propia.style.removeProperty('display');
    else propia.style.setProperty('display', 'none', 'important');
  }
  const quorumCard=$('quorum-card');if(quorumCard)quorumCard.style.display=asistenciaActiva?'':'none';
  const prioridadesCard=$('prioridades-card');if(prioridadesCard)prioridadesCard.style.display='';
  if (typeof updateSurveyMetaSummary === 'function') updateSurveyMetaSummary();
  const ausCard = $('ausencias-card');
  if (ausCard) {
    if (!asistenciaActiva || ausCard.dataset.available === '0') ausCard.style.display = 'none';
    else ausCard.style.display = isLastSec ? 'block' : 'none';
  }
}

function updateSurveyMetaSummary() {
  const el = $('survey-meta-summary');
  if (!el) return;
  const parts = [];
  if (asistenciaActiva) {
    const prob = Number($('aus-prob-slider')?.value);
    const cat = typeof ASISTENCIA_CATEGORIAS !== 'undefined'
      ? ASISTENCIA_CATEGORIAS.find(([p]) => p === prob)
      : null;
    parts.push('Asistencia: ' + (cat ? `${cat[1]} (${prob}%)` : `${prob || 75}%`));
    if (typeof readQuorum === 'function') {
      const q = readQuorum();
      parts.push('Mínimo: ' + (q === null ? 'Sin pref.' : `${q} pers.`));
    }
  }
  if (typeof readPrioridades === 'function') {
    const nPrio = Object.keys(readPrioridades() || {}).length;
    parts.push(`Prioridades: ${nPrio}/5`);
  }
  el.textContent = parts.join(' · ') || 'Pulsa para ajustar';
}

function _detectConditionalUnlocks(st, secs) {
  const curVisQ = new Set();
  const curVisSecs = new Set();
  schema.forEach(q => {
    if (!q.config?.esEncabezado && esVisible(q, st)) curVisQ.add(q.id);
  });
  secs.forEach(s => {
    if (!_secNoAplica(s, st)) curVisSecs.add(s.nombre || s.titulo);
  });
  if (_prevVisibleQids !== null) {
    const newlyVisQ = schema.filter(q => !q.config?.esEncabezado && curVisQ.has(q.id) && !_prevVisibleQids.has(q.id));
    const newlyVisSecs = secs.filter(s => curVisSecs.has(s.nombre || s.titulo) && !_prevVisibleSecs.has(s.nombre || s.titulo));
    newlyVisQ.forEach(q => {
      const card = cardFor(q.id);
      if (card) {
        card.classList.remove('card-just-revealed');
        void card.offsetWidth;
        card.classList.add('card-just-revealed');
      }
    });
    if (newlyVisSecs.length) {
      showStatus(`Nueva sección disponible: «${newlyVisSecs[0].titulo}»`, 'ok', 4000);
    } else if (newlyVisQ.length) {
      showStatus(`Nueva pregunta condicional: «${newlyVisQ[0].label}»`, 'ok', 3500);
    }
  }
  _prevVisibleQids = curVisQ;
  _prevVisibleSecs = curVisSecs;
}

// Muestra TODAS las tarjetas visibles de la sección activa; el resto queda
// oculta (display:none). La sección activa es la que contiene la pregunta en
// SEC_ESTADO.idx.
function applySectionPaging() {
  const container = $('questions-container');
  if (!container) return;
  if (!schema.length) { _applyMetaCardVisibility(null, []); syncQuestionCardOrder(); renderRail(); renderBottomBar(); return; }
  secClampIndex();
  const st = readState().answers;
  const secs = seccionesDelEsquema();
  const cur = _secDeIdx(SEC_ESTADO.idx, secs) || secs[0];
  _applyMetaCardVisibility(cur, secs, st);
  _detectConditionalUnlocks(st, secs);
  syncQuestionCardOrder();
  let activeIds = null;
  if (cur) {
    activeIds = new Set(_secItemsVisibles(cur, st).map(it => it.q.id));
    if (cur.encabezadoIdx >= 0 && _secDeIdx(SEC_ESTADO.idx, secs) === cur) {
      activeIds.add(schema[cur.encabezadoIdx].id);
    }
    if (!activeIds.size && cur.items.length) activeIds.add(cur.items[0].q.id);
  }
  [...container.querySelectorAll(':scope > .card[data-qid]')].forEach(c => {
    c.style.display = (activeIds && activeIds.has(c.dataset.qid)) ? '' : 'none';
  });
  renumberCards();
  renderRail();
  renderBottomBar();
  updateHiddenNotice();
}

// Recalcula todo tras cualquier cambio que pueda alterar visibilidad/estados.
function refreshSecciones() {
  if (activeMode !== 'survey') return;
  applySectionPaging();
  decorateSectionStats();
  if (typeof renderSecManageList === 'function') renderSecManageList();
  if (typeof syncSurveyDecisionBanners === 'function') syncSurveyDecisionBanners();
}

// Cambios de esquema desde el servidor que afectan a las condiciones:
//   · Una condición cuyo qid ya no existe se limpia (edit_pregunta) para no
//     dejar secciones ocultas permanentemente por datos huérfanos.
//   · Si la pregunta activa quedó oculta o eliminada, el raíl salta a la
//     primera visible.
// Se llama desde polling.js cuando `schemaChanged` (los cambios locales pasan
// por los flujos de questions.js/forms.js, que ya validan y refrescan).
function syncCondicionesTrasCambioEsquema() {
  const ids = new Set(schema.map(q => q.id));
  schema.forEach(q => {
    const cond = q.config && q.config.mostrarSi;
    if (!cond || !cond.qid || ids.has(cond.qid)) return;
    delete q.config.mostrarSi;
    if (user && typeof canEditQuestionOrder === 'function' && canEditQuestionOrder()) {
      apiAuth({
        action: 'edit_pregunta',
        eid: user.eid, nombre: user.nombre, pinHash: user.pinHash,
        questionId: q.id, label: q.label, config: q.config,
      }).catch(e => console.warn('No se pudo limpiar la condición de', q.id, e));
    }
  });
  const visIds = new Set(visibleQuestions().map(v => v.q.id));
  if (!visIds.has(schema[SEC_ESTADO.idx] && schema[SEC_ESTADO.idx].id)) {
    const first = visibleQuestions()[0];
    SEC_ESTADO.idx = first ? first.i : 0;
  }
  refreshSecciones();
}

// Umbral por defecto para interpretar el voto en pregunta probabilística.
// Mantener alineado con mapa.js y arbol.js.
const UMBRAL_PROB_VOTO = 0.5;

function _esRawProbabilidad(raw, tipoFuente) {
  if (tipoFuente) return tipoFuente === 'probabilidad-opcion';
  // Fallback si no se pasa tipo: heurística por forma
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  if ('estado' in raw) return false;
  const vals = Object.values(raw).filter(v => v != null && !isNaN(v));
  if (!vals.length) return false;
  return vals.every(v => {
    const n = Number(v);
    return n >= 0 && n <= 1 && n !== 3;
  });
}

// ── Estado de respuesta de una pregunta (para el raíl ✓/○) ─────────────────
function _secHasAnswer(raw, tipo) {
  if (raw == null) return false;
  if (tipo === 'textarea') return true;
  if (tipo === 'probabilidad-opcion') {
    return raw && typeof raw === 'object' &&
      Object.values(raw).some(v => v != null && !isNaN(v));
  }
  if (Array.isArray(raw)) return raw.length > 0;
  if (tipo === 'disponibilidad') {
    return !!(raw.rangos && raw.rangos.length) || !!raw.soloFinde || !!raw.meDaIgual || !!raw.noSe ||
           !!raw.preferirPuente || !!raw.irYVenir || (raw.diasMax != null && raw.diasMax !== 5);
  }
  if (tipo === 'horarios') {
    return !!((raw.disponibilidades && raw.disponibilidades.length) ||
              (raw.restricciones && raw.restricciones.length));
  }
  if (tipo === 'slider') return raw != null;
  if (typeof raw === 'object') {
    if ('estado' in raw) return true;
    return Object.values(raw).some(v => Number(v) !== 0);
  }
  return String(raw).length > 0;
}

function _secQuestionStatus(q, st) {
  if (typeof skippedQuestions !== 'undefined' && skippedQuestions.has(q.id)) return 'skipped';
  return _secHasAnswer(st[q.id], q.tipo) ? 'answered' : 'pending';
}

function _secOculta(sec, answers) {
  const h = sec.encabezadoIdx >= 0 ? schema[sec.encabezadoIdx] : null;
  return !!(h && h.config && h.config.mostrarSi && !esVisible(h, answers));
}

// ── Raíl de secciones ───────────────────────────────────────────────────────
// El raíl pinta SECCIONES (agrupaciones de config.seccion), no preguntas:
// cada entrada muestra el título de la sección, su estado global (check si
// todas sus preguntas visibles están respondidas, prohibido si ninguna
// aplica, relleno/vacío en otro caso) y una sublista con las preguntas. Al pie: «+ Nueva
// sección» y el ajuste «lo que responde el grupo».
function renderRail() {
  const rail = $('sec-rail');
  if (!rail) return;
  // Vaciar SOLO los hijos generados por el raíl: un innerHTML = '' borraría
  // también las etiquetas <script> que viven al final del body (el raíl es
  // contenedor directo de index.html), rompiendo toda la app.
  [...rail.children].forEach(c => { if (!c.matches('script')) c.remove(); });
  if (!schema.length) {
    rail.appendChild(div('sec-rail-empty', 'Sin secciones todavía'));
    rail.appendChild(secAddSectionButton());
    rail.appendChild(secGroupInfoRow());
    return;
  }
  const st = readState().answers;
  const secs = seccionesDelEsquema();
  const cur = _secDeIdx(SEC_ESTADO.idx, secs);
  let shownNum = 0;
  secs.forEach((sec, si) => {
    const items = _secItemsVisibles(sec, st);
    const allHidden = _secNoAplica(sec, st);
    const answered = items.length > 0 && items.every(it => _secQuestionStatus(it.q, st) !== 'pending');
    const active = cur === sec;
    if (!allHidden) shownNum++;

    const b = document.createElement('div');
    b.className = 'sec-rail-item' + (active ? ' active' : '') + (allHidden ? ' not-applicable' : '');
    b.setAttribute('role', 'listitem');
    // Iconos de estado en Font Awesome (antes ⌀/✓/●/○ como texto suelto).
    const statusIcon = allHidden ? '<i class="fa-solid fa-ban" aria-hidden="true"></i>'
      : answered ? '<i class="fa-solid fa-check" aria-hidden="true"></i>'
      : active ? '<i class="fa-solid fa-circle-dot" aria-hidden="true"></i>'
      : '<i class="fa-regular fa-circle" aria-hidden="true"></i>';
    const num = allHidden ? '—' : String(shownNum || 1).padStart(2, '0');
    // Ficha del raíl: zona navegable (botón) + botón de gestionar sección,
    // que abre un menú inline con Renombrar / Eliminar sección / Añadir pregunta.
    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'sec-rail-main';
    main.innerHTML =
      `<span class="sec-rail-status" aria-hidden="true">${statusIcon}</span>` +
      `<span class="sec-rail-num">${num}</span>` +
      `<span class="sec-rail-label">${esc(sec.titulo)}</span>` +
      (allHidden ? '<span class="sec-rail-na">no aplica</span>' : '');
    main.title = allHidden ? sec.titulo + ' — no aplica con las respuestas actuales' : sec.titulo;
    // Las secciones «no aplican» no son navegables: la ficha principal queda
    // inerte (antes el clic sí saltaba a una sección sin contenido visible),
    // pero el botón «gestionar» de al lado SIGUE ACTIVO: es la única vía para
    // quitar la condición, renombrar o eliminar una sección tachada. Si también
    // se desactivara, esas secciones quedarían atrapadas en el raíl para
    // siempre (ni reversibles ni borrables).
    if (allHidden) {
      // La ficha NO se deshabilita con `disabled` (los botones deshabilitados
      // no emiten eventos: ni clic, ni doble clic, ni focus → la sección
      // tachada quedaba totalmente inerte e irrevertible). Se marca con
      // aria-disabled y un flag: sigue aceptando el doble clic de atajo y los
      // lectores de pantalla la reportan como «no disponible».
      main.disabled = false;
      main.setAttribute('aria-disabled', 'true');
      main.dataset.noAplica = '1';
      main.style.cursor = 'default';
      // Doble clic sobre la ficha → directamente a «quitar condición».
      main.addEventListener('dblclick', () => {
        const h = _secMarcaConCondicion(sec);
        if (h) _secQuitarCondicion(h);
      });
    } else {
      main.addEventListener('click', () => {
        const idx = _secPrimeraVisible(sec, st);
        if (idx >= 0) goToSection(idx);
      });
    }
    b.appendChild(main);

    // Botón «gestionar sección» (menú inline bajo la ficha). En las secciones
    // «no aplica» sustituye al título como única interacción posible, así que
    // nunca debe quedar deshabilitado ni oculto por opacidad heredada.
    const tool = document.createElement('button');
    tool.type = 'button';
    tool.className = 'sec-rail-tool sec-rail-manage';
    tool.disabled = false;
    tool.style.opacity = '1';
    tool.innerHTML = '<i class="fa-solid fa-folder-open" aria-hidden="true"></i>';
    tool.title = 'Gestionar sección «' + sec.titulo + '»';
    tool.setAttribute('aria-label', 'Gestionar sección ' + sec.titulo);
    tool.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      toggleSecManageMenu(b, sec);
    });
    b.appendChild(tool);

    // Sublista de preguntas de la sección (navegación fina dentro de ella).
    if (items.length) {
      const sub = div('sec-rail-sub');
      items.forEach(it => {
        const s = document.createElement('button');
        s.type = 'button';
        s.className = 'sec-rail-subitem' + (it.i === SEC_ESTADO.idx ? ' current' : '');
        const qStatus = _secQuestionStatus(it.q, st);
        const dot = qStatus === 'skipped'
          ? '<i class="fa-solid fa-forward-step" aria-hidden="true"></i>'
          : qStatus === 'answered'
            ? '<i class="fa-solid fa-check" aria-hidden="true"></i>'
            : it.i === SEC_ESTADO.idx
              ? '<i class="fa-solid fa-circle-dot" aria-hidden="true"></i>'
              : '<i class="fa-regular fa-circle" aria-hidden="true"></i>';
        s.innerHTML = `<span class="sub-dot">${dot}</span><span class="sub-txt">${esc(it.q.label)}</span>`;
        s.title = it.q.label + (qStatus === 'skipped' ? ' (omitida)' : '');
        s.addEventListener('click', e => { e.stopPropagation(); goToSection(it.i, it.q.id); });
        sub.appendChild(s);
      });
      b.appendChild(sub);
    }
    rail.appendChild(b);
  });

  rail.appendChild(secAddSectionButton());
  rail.appendChild(secGroupInfoRow());
}

// ── Menú inline «gestionar sección» (ficha del raíl) ────────────────────────
// Acciones: Renombrar · Eliminar sección · Añadir pregunta aquí.
let _secManageOpen = null;   // { host, panel } del menú abierto (solo uno a la vez)

function _secCerrarMenu() {
  if (_secManageOpen) {
    _secManageOpen.panel.remove();
    _secManageOpen = null;
  }
}

async function _secAbrirCondicion(host, sec, btnItem, panel) {
  let h = secHeaderPara(sec.nombre);
  if (!h) { await crearSeccion(sec.nombre); h = secHeaderPara(sec.nombre); }
  if (!h) { showStatus('No se pudo preparar la sección', 'err'); return; }
  panel.innerHTML = '';
  const box = div('sec-rail-cond'), edHost = div('cond-editor-host');
  const ed = buildCondEditor(edHost, schema, h.id, h.config && h.config.mostrarSi);
  const row = div('sec-rail-del-actions');
  row.innerHTML = '<button type="button" class="btn-pc sec-cd-cancel">Cancelar</button>' +
                  '<button type="button" class="btn-propose sec-cd-ok">Guardar</button>';
  box.append(edHost, row); panel.appendChild(box);
  row.querySelector('.sec-cd-cancel').addEventListener('click', e => { e.stopPropagation(); _secCerrarMenu(); });
  row.querySelector('.sec-cd-ok').addEventListener('click', async e => {
    e.stopPropagation();
    const cond = ed.read();
    if (cond) {
      const err = validarMostrarSi(cond, schema, h.id);
      if (err) { showStatus(err, 'err', 6000); return; }
      const src = schema.find(x => x.id === cond.qid);
      if (_secNormNombre(src && src.config && src.config.seccion) === _secNormNombre(sec.nombre)) {
        showStatus('La condición no puede depender de una pregunta de la misma sección.', 'err', 6000); return;
      }
    }
    const cfg = Object.assign({}, h.config || {});
    if (cond) cfg.mostrarSi = cond; else delete cfg.mostrarSi;
    const orderError=validatePresentationChange(schema.map(x=>x.id===h.id?{...x,config:cfg}:x));
    if(orderError){showStatus(orderError,'err',8000);return;}
    try {
      await apiAuth({ action: 'edit_pregunta', eid: user.eid, nombre: user.nombre,
                      pinHash: user.pinHash, questionId: h.id, label: h.label, config: cfg });
      h.config = cfg; lastRaw = ''; pollOnce(); _secCerrarMenu(); refreshSecciones();
      showStatus(cond ? 'Condición de la sección guardada.' : 'Sección sin condición.', 'ok', 4000);
    } catch (err) { showStatus('No se pudo guardar: ' + err.message, 'err'); }
  });
}

function toggleSecManageMenu(host, sec) {
  const yaAbierto = _secManageOpen && _secManageOpen.host === host;
  _secCerrarMenu();
  if (yaAbierto) return;
  const panel = div('sec-rail-menu');
  panel.setAttribute('role', 'menu');
  const mk = (label, cls, fn) => {
    const it = document.createElement('button');
    it.type = 'button';
    it.className = 'sec-rail-menu-item' + (cls ? ' ' + cls : '');
    it.innerHTML = label;
    it.addEventListener('click', e => { e.stopPropagation(); fn(it, panel); });
    panel.appendChild(it);
    return it;
  };
  mk('<i class="fa-solid fa-pen" aria-hidden="true"></i> Renombrar sección', '', (it, p) => _secAbrirRenombrar(host, sec, it, p));
  mk('<i class="fa-solid fa-plus" aria-hidden="true"></i> Añadir pregunta aquí', '', () => { _secCerrarMenu(); abrirAddPreguntaEnSeccion(sec.nombre || ''); });
  if (sec.nombre) mk('<i class="fa-solid fa-code-branch" aria-hidden="true"></i> Condición de la sección', '', (it, p) => _secAbrirCondicion(host, sec, it, p));
  // Sección tachada («no aplica»): acceso directo para volver a mostrarla sin
  // tener que reabrir el editor de condiciones.
  const marcaCond = _secMarcaConCondicion(sec);
  if (marcaCond) {
    mk('<i class="fa-solid fa-eye" aria-hidden="true"></i> Volver a aplicar (quitar condición)', 'ok',
      (it, p) => _secQuitarCondicion(marcaCond, it));
  }
  mk('<i class="fa-solid fa-trash" aria-hidden="true"></i> Eliminar sección', 'danger', (it, p) => _secAbrirEliminar(host, sec, it, p));
  host.appendChild(panel);
  _secManageOpen = { host, panel };
}

// Cerrar el menú al hacer clic fuera de él o pulsar Escape.
document.addEventListener('click', e => {
  if (_secManageOpen && !e.target.closest('.sec-rail-item')) _secCerrarMenu();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') _secCerrarMenu();
});

// Marca (encabezado) de una sección si tiene una condición «mostrarSi» puesta;
// null en otro caso. Es la causa típica de que la sección quede tachada.
function _secMarcaConCondicion(sec) {
  if (!sec || !sec.nombre) return null;
  const h = secHeaderPara(sec.nombre);
  return (h && reglasCondicion(h.config?.mostrarSi).length) ? h : null;
}

// Quita la condición de visibilidad a la marca de una sección: la sección deja
// de estar tachada y vuelve a ser navegable/borrable. Optimista + edit_pregunta.
async function _secQuitarCondicion(h, btn) {
  if (!user) { showStatus('Inicia sesión para editar secciones', 'err'); return false; }
  if (btn) { btn.disabled = true; btn.textContent = 'Quitando…'; }
  const cfg = Object.assign({}, h.config || {});
  delete cfg.mostrarSi;
  try {
    await apiAuth({ action: 'edit_pregunta', eid: user.eid, nombre: user.nombre,
                    pinHash: user.pinHash, questionId: h.id, label: h.label, config: cfg });
    h.config = cfg;
    lastRaw = '';
    _secCerrarMenu();
    pollOnce();
    refreshSecciones();
    showStatus(`Sección «${h.label}» visible otra vez (se quitó su condición).`, 'ok', 5000);
    return true;
  } catch (e) {
    if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-eye" aria-hidden="true"></i> Volver a aplicar (quitar condición)'; }
    showStatus('No se pudo quitar la condición: ' + e.message, 'err');
    return false;
  }
}

// Renombrar: replica el nuevo nombre en config.seccion de TODAS sus preguntas
// (vía edit_pregunta) y renombra también la tarjeta «marca».
function _secAbrirRenombrar(host, sec, btnItem, panel) {
  panel.innerHTML = '';
  const form = div('sec-rail-rename-form');
  const inp = document.createElement('input');
  inp.type = 'text'; inp.maxLength = 60; inp.value = sec.nombre || sec.titulo;
  inp.setAttribute('aria-label', 'Nuevo nombre de la sección');
  const ok = document.createElement('button');
  ok.type = 'button'; ok.className = 'btn-propose sec-rm-ok'; ok.textContent = 'Guardar';
  const cancel = document.createElement('button');
  cancel.type = 'button'; cancel.className = 'btn-pc sec-rm-cancel'; cancel.textContent = 'Cancelar';
  form.append(inp, ok, cancel);
  panel.appendChild(form);
  inp.focus(); inp.select();
  cancel.addEventListener('click', e => { e.stopPropagation(); _secCerrarMenu(); });
  const run = async () => {
    const nuevo = inp.value.trim();
    if (!nuevo) { inp.focus(); return; }
    if (nuevo.toLowerCase() === String(sec.nombre || '').trim().toLowerCase() &&
        !(sec.encabezadoIdx >= 0 && schema[sec.encabezadoIdx] &&
          schema[sec.encabezadoIdx].label !== nuevo)) {
      _secCerrarMenu(); return;
    }
    ok.disabled = true; ok.textContent = 'Guardando…';
    await renombrarSeccion(sec.nombre || sec.titulo, nuevo);
  };
  ok.addEventListener('click', e => { e.stopPropagation(); run(); });
  inp.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); run(); }
    if (e.key === 'Escape') _secCerrarMenu();
  });
}

// Eliminación en dos pasos con aviso claro (inline, sin window.confirm).
function _secAbrirEliminar(host, sec, btnItem, panel) {
  panel.innerHTML = '';
  const nPreg = sec.items.filter(it => !(it.q.config && it.q.config.esEncabezado)).length;
  const box = div('sec-rail-del-confirm');
  box.innerHTML =
    `<div class="sec-rail-del-txt">¿Eliminar la <b>sección «${esc(sec.titulo)}»</b>? ` +
    (nPreg
      ? `Sus <b>${nPreg}</b> pregunta${nPreg === 1 ? '' : 's'} NO se borran: pasarán a ` +
        `«Sin sección» (solo desaparece la agrupación y su marca del raíl).`
      : 'Solo se eliminará su marca del raíl (la sección está vacía).') +
    ` Se aplica para todo el grupo.</div>` +
    '<div class="sec-rail-del-actions">' +
      '<button type="button" class="btn-pc sec-rd-cancel">Cancelar</button>' +
      '<button type="button" class="btn-pc btn-pc-contra sec-rd-ok">Sí, eliminar sección</button>' +
    '</div>';
  panel.appendChild(box);
  box.querySelector('.sec-rd-cancel').addEventListener('click', e => {
    e.stopPropagation(); _secCerrarMenu();
  });
  box.querySelector('.sec-rd-ok').addEventListener('click', async e => {
    e.preventDefault();
    e.stopPropagation();
    const okBtn = box.querySelector('.sec-rd-ok');
    okBtn.disabled = true; okBtn.textContent = 'Eliminando…';
    await eliminarSeccion(sec.nombre || sec.titulo);
  });
}

// Repite el slug de crearSeccion para que las marcas generadas coincidan.
function _secHeaderId(nombre) {
  return 'seccion_' + String(nombre).toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '').slice(0, 40);
}

// ¿Es esta pregunta la «marca» (encabezado) de la sección `nombre`?
function _esMarcaDeSeccion(q, nombre) {
  if (!q || !q.config || !q.config.esEncabezado) return false;
  const key = _secNormNombre(nombre);
  return _secNormNombre(q.config.seccion || q.label) === key || q.id.startsWith(_secHeaderId(nombre));
}

// Renombra una sección: replica el nuevo nombre en config.seccion de todas
// sus preguntas (edit_pregunta) y actualiza también la etiqueta de la marca.
async function renombrarSeccion(nombreViejo, nombreNuevo) {
  if (!user) { showStatus('Inicia sesión para renombrar secciones', 'err'); return false; }
  nombreNuevo = String(nombreNuevo || '').trim();
  if (!nombreNuevo) return false;
  const key = _secNormNombre(nombreViejo);
  const sec = seccionesDelEsquema().find(s => _secNormNombre(s.nombre || s.titulo) === key);
  if (!sec) { showStatus('No se encontró la sección', 'err'); return false; }

  let ok = 0, errs = 0;
  for (const { q } of sec.items) {
    const esMarca = !!(q.config && q.config.esEncabezado);
    const newCfg = Object.assign({}, q.config || {}, { seccion: nombreNuevo });
    try {
      await apiAuth({
        action: 'edit_pregunta',
        eid: user.eid, nombre: user.nombre, pinHash: user.pinHash,
        questionId: q.id, label: esMarca ? nombreNuevo : q.label, config: newCfg,
      });
      q.config = newCfg;
      if (esMarca) q.label = nombreNuevo;
      ok++;
    } catch (e) { console.warn('Renombrar', q.id, e); errs++; }
  }
  showStatus(errs ? `Renombrado parcial: ${ok} bien, ${errs} con error.`
                  : `Sección renombrada a «${nombreNuevo}».`, errs ? 'err' : 'ok', 5000);
  lastRaw = '';
  pollOnce();
  _secCerrarMenu();
  goToSectionDeNombre(nombreNuevo);
  return !errs;
}
// Elimina una sección: borra la tarjeta «marca» (delete_pregunta) y quita
// config.seccion a sus preguntas, que pasan a «Sin sección» (conservadas).
async function eliminarSeccion(nombre) {
  if (!user) { showStatus('Inicia sesión para eliminar secciones', 'err'); return false; }
  nombre = String(nombre || '').trim();
  if (!nombre) return false;
  const key = _secNormNombre(nombre);
  // Preguntas de la sección: por config.seccion, y también las sueltas que
  // solo están agrupadas por SU PROPIA etiqueta (secciones implícitas del
  // raíl sin nombre explícito). Sin esto, una sección tachada «vacía» no
  // encontraba nada que borrar y el botón parecía no hacer nada.
  const preguntas = schema.filter(q =>
    q.config && !_esMarcaDeSeccion(q, nombre) &&
    (_secNormNombre(q.config.seccion || '') === key ||
     (!(q.config.seccion || '').trim() && !(q.config.esEncabezado) && _secNormNombre(q.label) === key)));
  let marcas = schema.filter(q => _esMarcaDeSeccion(q, nombre));
  if (!marcas.length) {
    // Marca cuyo nombre difiere ligeramente (p. ej. tras renombrar a medias):
    // cualquier encabezado cuya sección o etiqueta coincida en normalizado.
    marcas = schema.filter(q => q.config && q.config.esEncabezado &&
      (_secNormNombre(q.config.seccion || '') === key || _secNormNombre(q.label) === key));
  }
  if (!preguntas.length && !marcas.length) {
    _secCerrarMenu();
    refreshSecciones();
    showStatus(`No se encontró ninguna pregunta ni marca de la sección «${nombre}». Revisa el raíl.`, 'err', 7000);
    return false;
  }
  let errs = 0;
  // 1) Las preguntas pasan a «Sin sección» ANTES de borrar la marca, para que
  //    en ningún momento queden huérfanas de un grupo que ya no existe.
  for (const q of preguntas) {
    const newCfg = Object.assign({}, q.config || {});
    delete newCfg.seccion;
    try {
      await apiAuth({
        action: 'edit_pregunta',
        eid: user.eid, nombre: user.nombre, pinHash: user.pinHash,
        questionId: q.id, label: q.label, config: newCfg,
      });
      q.config = newCfg;
    } catch (e) {
      console.warn('No se pudo mover a «Sin sección» la pregunta', q.id, e);
      errs++;
    }
  }
  // 2) Borrar la/s marca/s
  for (const m of marcas) {
    try {
      await apiAuth({
        action: 'delete_pregunta',
        eid: user.eid, nombre: user.nombre, pinHash: user.pinHash,
        questionId: m.id,
      });
      schema = schema.filter(x => x.id !== m.id);
      const card = cardFor(m.id);
      if (card) card.remove();
    } catch (e) {
      console.warn('No se pudo borrar la marca de sección', m.id, e);
      errs++;
    }
  }
  _secCerrarMenu();
  if (!errs) {
    showStatus(`Sección «${nombre}» eliminada. ${preguntas.length} pregunta${preguntas.length === 1 ? '' : 's'} pasaron a «Sin sección».`,
               'ok', 7000);
  } else {
    showStatus(`La sección se eliminó parcialmente (${errs} operación(es) con error). Revisa el raíl.`, 'err', 8000);
  }
  lastRaw = '';
  pollOnce();
  refreshSecciones();
  return !errs;
}

// Abre # add-q-form (tarjeta «Ampliar el cuestionario») con la sección ya
// seleccionada en el desplegable. Llamado desde el menú de gestionar y la lista.
function abrirAddPreguntaEnSeccion(nombre) {
  const f = $('add-q-form'), t = $('btn-toggle-add-q');
  if (t && !f.classList.contains('open')) t.click();  // rebind de secciones/condición
  const sel = $('add-q-seccion');
  if (sel) {
    const key = _secNormNombre(nombre);
    const op = key ? [...sel.options].find(o => _secNormNombre(o.value) === key) : null;
    sel.value = op ? op.value : '';
    if (typeof syncAddQSeccionField === 'function') syncAddQSeccionField();
    rebindAddQPosition(); rebindAddQCond(true);
  }
  if (f) f.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const lbl = $('add-q-label');
  if (lbl) setTimeout(() => lbl.focus(), 250);
}

// Botón «+ Nueva sección» del pie del raíl: pide un nombre de forma inline
// (sin window.prompt) y crea una tarjeta «marca» (textarea informativa con
// config.esEncabezado + config.seccion) que da identidad al grupo en el raíl.
function secAddSectionButton() {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'sec-rail-add';
  btn.innerHTML = '<i class="fa-solid fa-plus" aria-hidden="true"></i> Nueva sección';
  btn.addEventListener('click', () => {
    btn.style.display = 'none';
    const form = div('sec-rail-add-form');
    form.innerHTML =
      '<input type="text" maxlength="60" placeholder="Nombre de la sección">' +
      '<div class="sec-rail-add-actions">' +
        '<button type="button" class="btn-pc sec-aa-cancel" type="button">Cancelar</button>' +
        '<button type="button" class="btn-propose sec-aa-ok">Crear →</button>' +
      '</div>';
    railInsertAfter(btn, form);
    const inp = form.querySelector('input');
    inp.focus();
    const close = () => { form.remove(); btn.style.display = ''; };
    form.querySelector('.sec-aa-cancel').addEventListener('click', close);
    const crear = async () => {
      const nombre = inp.value.trim();
      if (!nombre) { inp.focus(); return; }
      close();
      await crearSeccion(nombre);
    };
    form.querySelector('.sec-aa-ok').addEventListener('click', crear);
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter') crear();
      if (e.key === 'Escape') close();
    });
  });
  return btn;
}
function railInsertAfter(anchor, node) {
  const rail = $('sec-rail');
  if (!rail) return;
  const groupinfo = rail.querySelector('.sec-groupinfo-row');
  if (groupinfo) rail.insertBefore(node, groupinfo);
  else rail.appendChild(node);
}

// Crea la tarjeta «marca» de una sección nueva (optimista + add_pregunta).
async function crearSeccion(nombre) {
  if (!user) { showStatus('Inicia sesión para crear secciones', 'err'); return; }
  const id = 'seccion_' + nombre.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) + '_' + Date.now().toString(36);
  const pregunta = { id, tipo: 'textarea', label: nombre, opciones: [],
                     config: { esEncabezado: true, seccion: nombre, descripcion: '' } };
  schema.push(pregunta);
  const card = buildQuestionCard(pregunta, schema.length - 1);
  const cont = $('questions-container');
  if (card && cont) {
    // Colocar la marca justo antes de la primera pregunta ya asignada a esta
    // sección (si existe), para que DOM y esquema queden alineados.
    const key = String(nombre).trim().toLowerCase();
    const firstInSec = schema.find(x => x.id !== id && x.config && !x.config.esEncabezado &&
      String(x.config.seccion || '').trim().toLowerCase() === key);
    if (firstInSec && cardFor(firstInSec.id)) cardFor(firstInSec.id).before(card);
    else cont.appendChild(card);
  }
  const emptyNotice = cont && cont.querySelector('[data-empty-notice]');
  if (emptyNotice) emptyNotice.remove();
  try {
    await apiPost({ action: 'add_pregunta', eid: user.eid, nombre: user.nombre,
                    pinHash: user.pinHash, pregunta });
    lastRaw = '';
    await pollOnce();
    // Navegar a la sección nueva tras el guardado real (usa el índice fresco
    // del esquema sincronizado). Aunque todavía no tenga preguntas visibles,
    // la tarjeta «marca» es suficiente para navegar hasta ella.
    if (typeof goToSectionDeNombre === 'function') goToSectionDeNombre(nombre);
    else refreshSecciones();
    setTimeout(() => window.scrollTo({ top: 0, behavior: 'smooth' }), 40);
    showStatus(`Sección «${nombre}» creada. Añade preguntas y asígnalas desde el botón Editar de cada ficha.`, 'ok', 6000);
  } catch (e) {
    if (card) card.remove();
    const i = schema.indexOf(pregunta);
    if (i >= 0) schema.splice(i, 1);
    showStatus('No se pudo crear la sección: ' + e.message, 'err');
    refreshSecciones();
  }
}

// Fila de ajuste «lo que responde el grupo» (visible/plegado/esperar).
function secGroupInfoRow() {
  const row = div('sec-groupinfo-row');
  row.innerHTML =
    '<label>Grupo:</label>' +
    '<select class="sec-groupinfo-select" aria-label="Mostrar respuestas del grupo">' +
      '<option value="visible">Mostrar siempre</option>' +
      '<option value="plegado">Plegado</option>' +
      '<option value="esperar">Tras responder</option>' +
    '</select>';
  const sel = row.querySelector('select');
  sel.value = getGroupInfoMode();
  sel.addEventListener('change', () => setGroupInfoMode(sel.value));
  return row;
}

// ── Barra inferior fija: Anterior · sección n/N · Siguiente · Enviar ───────
// La unidad de navegación es la SECCIÓN (agrupación de config.seccion), no la
// pregunta: «2 de 5» cuenta secciones con contenido aplicable.
function renderBottomBar() {
  const bar = $('sec-nav');
  if (!bar) return;
  bar.classList.toggle('visible', activeMode === 'survey');
  const st = readState().answers;
  const secs = seccionesDelEsquema();
  const cur = _secDeIdx(SEC_ESTADO.idx, secs) || secs[0];
  // Secciones navegables = las que tienen al menos una tarjeta para mostrar
  // (preguntas visibles o la propia marca de encabezado).
  const navSecs = secs.filter(s => _secPrimeraVisible(s, st) >= 0);
  const total = Math.max(navSecs.length, 1);
  let pos = Math.max(1, navSecs.indexOf(cur) + 1);
  const label = $('sec-pos');
  if (label) label.textContent = `Sección ${pos} de ${total}`;
  const fill = $('sec-bar-fill');
  if (fill) fill.style.width = ((pos / total) * 100) + '%';
  const prev = $('sec-prev'), next = $('sec-next');
  if (prev) prev.disabled = pos <= 1;
  if (next) {
    next.disabled = pos >= total;
    next.innerHTML = 'Siguiente <i class="fa-solid fa-arrow-right" aria-hidden="true"></i>';
  }
  const submit = $('sec-submit');
  const isLast = pos >= total;
  if (submit) submit.classList.toggle('is-final', isLast);
  syncSubmitBar();
}

// ── Panel «Lo que responde el grupo» bajo cada sección ─────────────────────
function decorateSectionStats() {
  const container = $('questions-container');
  if (!container) return;
  const mode = getGroupInfoMode();
  const submitted = getMySubmittedAnswers();
  const hasResp = Array.isArray(respuestas) && respuestas.length > 0;
  [...container.querySelectorAll(':scope > .card[data-qid]')].forEach(card => {
    const qid = card.dataset.qid;
    const q = schema.find(x => x.id === qid);
    if (!q || q.tipo === 'textarea') return;
    let wrap = card.querySelector(':scope > .reform-stats-wrap');
    if (!hasResp) {
      if (wrap) wrap.remove();
      return;
    }
    if (!wrap) {
      wrap = div('reform-stats-wrap');
      wrap.innerHTML = `
        <div class="reform-stats-head">
          <span><i class="fa-solid fa-chart-simple" aria-hidden="true"></i> Lo que responde el grupo <small style="opacity:0.8">(${respuestas.length} resp.)</small></span>
          <span class="reform-stats-tools">
            <button type="button" class="btn-link-like btn-toggle-stats"></button>
          </span>
        </div>
        <div class="reform-stats-body" id="reform-section-${esc(qid)}"></div>`;
      card.appendChild(wrap);
      wrap.querySelector('.btn-toggle-stats').addEventListener('click', e => {
        const body = wrap.querySelector('.reform-stats-body');
        const hidden = body.style.display === 'none';
        body.style.display = hidden ? '' : 'none';
        e.currentTarget.textContent = hidden ? 'Ocultar' : 'Mostrar';
      });
    }
    const answered = _secHasAnswer(readState().answers[qid], q.tipo);
    let open = true;
    if (mode === 'plegado') open = false;
    else if (mode === 'esperar') open = answered;
    const body = wrap.querySelector('.reform-stats-body');
    body.style.display = open ? '' : 'none';
    const tgl = wrap.querySelector('.btn-toggle-stats');
    if (tgl) tgl.textContent = open ? 'Ocultar' : 'Mostrar';
    renderReformSectionFor(qid, submitted);
  });
}

// Pinta las estadísticas del grupo de UNA pregunta (usa el motor del
// reformulario vía su override de sección única, sin parchearlo).
let _secStatsTimer = null;
function renderReformSectionFor(qid, myAnsPre) {
  const box = $('reform-section-' + qid);
  if (!box || typeof buildAnalyticalCard !== 'function') return;
  const q = schema.find(x => x.id === qid);
  if (!q) { box.innerHTML = ''; return; }
  try {
    box.innerHTML = '';
    const myAns = myAnsPre !== undefined ? myAnsPre : getMySubmittedAnswers();
    const card = buildAnalyticalCard(q, 0, myAns, { readOnly: true });
    if (card) {
      card.classList.add('ref-card-embedded');
      box.appendChild(card);
    } else {
      box.innerHTML = '<div class="reform-stats-empty">Tipo de pregunta sin estadísticas disponibles todavía.</div>';
    }
  } catch (e) {
    console.warn('No se pudieron calcular las estadísticas de', qid, e);
    box.innerHTML = '';
  }
}

// Repinta los paneles de estadísticas de forma agrupada (debounced) cuando
// llegan datos nuevos (polling, envíos, cambios de esquema…).
function scheduleRefreshSections() {
  clearTimeout(_secStatsTimer);
  _secStatsTimer = setTimeout(() => {
    if (activeMode === 'survey') decorateSectionStats();
  }, 350);
}

// Barras flotantes: solo existe la barra inferior del cuestionario.
function updateFloatingBars() {
  const nav = $('sec-nav');
  if (nav) nav.classList.toggle('visible', activeMode === 'survey' && schema.length > 0);
}

// ── Enlazado (se llama una vez desde main.js, en DOMContentLoaded) ─────────
function initSecciones() {
  const prev = $('sec-prev'), next = $('sec-next');
  if (prev) prev.addEventListener('click', prevSection);
  if (next) next.addEventListener('click', nextSection);
  // El envío (#sec-submit) se enlaza en bindSubmit() (answers.js), que es el
  // dueño del flujo; aquí solo la navegación y el ajuste de información.
  const fab = $('sec-rail-fab'), bk = $('sec-rail-backdrop'), rail = $('sec-rail');
  const setRail = open => { if (!rail) return; rail.classList.toggle('open', open); if (bk) bk.hidden = !open; };
  if (fab)  fab.addEventListener('click', () => setRail(!rail.classList.contains('open')));
  if (bk)   bk.addEventListener('click', () => setRail(false));
  if (rail) rail.addEventListener('click', e => { if (e.target.closest('.sec-rail-main, .sec-rail-subitem')) setRail(false); });

  const sel = $('sec-groupinfo-mode');
  if (sel) {
    sel.value = getGroupInfoMode();
    sel.addEventListener('change', () => setGroupInfoMode(sel.value));
  }

  // Teclado: ← → para navegar entre secciones.
  document.addEventListener('keydown', e => {
    if (activeMode !== 'survey' || !schema.length) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
    if (e.key === 'ArrowRight') nextSection();
    if (e.key === 'ArrowLeft') prevSection();
  });
}

// Hook global opcional: otros módulos pueden avisar de que cambió algo.
window.onSecChange = refreshSecciones;

// ── Lista de gestión de secciones (#sec-manage-list, tarjeta «Secciones del
//    cuestionario» en forms.js/index.html) ───────────────────────────────────
// Render de todas las secciones con sus acciones (renombrar · eliminar ·
// añadir pregunta aquí). Se repinta desde refreshSecciones().
function renderSecManageList() {
  const host = $('sec-manage-list');
  if (!host) return;
  host.innerHTML = '';
  const secs = seccionesDelEsquema();
  if (!secs.length) {
    host.innerHTML = '<div class="sec-manage-empty">Sin secciones todavía: crea la primera con el botón de arriba.</div>';
    return;
  }
  const st = readState().answers;
  secs.forEach((sec, i) => {
    const row = div('sec-manage-item');
    const noAplica = _secOculta(sec, st) ||
      (_secItemsVisibles(sec, st).length === 0 &&
       sec.items.some(it => !(it.q.config && it.q.config.esEncabezado)));
    if (noAplica) row.classList.add('not-applicable');
    const nPreg = sec.items.filter(it => !(it.q.config && it.q.config.esEncabezado)).length;
    const nom = sec.nombre || sec.titulo;
    const meta = document.createElement('span');
    meta.className = 'sec-manage-meta';
    meta.innerHTML =
      `<span class="sec-manage-num">${String(i + 1).padStart(2, '0')}</span>` +
      `<button type="button" class="sec-manage-nombre" title="Ir a esta sección">${esc(sec.titulo)}</button>` +
      (noAplica ? '<span class="sec-rail-na">no aplica</span> ' : '') +
      `<span class="sec-manage-count">${nPreg} preg. · ${_secItemsVisibles(sec, st).length} visibles</span>`;
    meta.querySelector('.sec-manage-nombre').addEventListener('click', () => {
      const idx = _secPrimeraVisible(sec, st);
      if (idx >= 0) goToSection(idx);
    });

    const tools = div('sec-manage-tools');
    const mk = (txt, title, cls, fn) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'sec-rail-tool' + (cls ? ' ' + cls : '');
      b.innerHTML = txt; b.title = title;
      b.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); fn(b, row); });
      tools.appendChild(b);
      return b;
    };
    mk('<i class="fa-solid fa-pen" aria-hidden="true"></i>', 'Renombrar sección «' + sec.titulo + '»', '', (b, row) => secManageAbrirRename(row, sec));
    mk('<i class="fa-solid fa-plus" aria-hidden="true"></i>', 'Añadir pregunta en «' + sec.titulo + '»', '', () => abrirAddPreguntaEnSeccion(nom));
    // Sección tachada: acceso directo para quitar la condición que la oculta.
    const marcaCond = _secMarcaConCondicion(sec);
    if (marcaCond) {
      mk('<i class="fa-solid fa-eye" aria-hidden="true"></i>', 'Quitar la condición y volver a aplicar «' + sec.titulo + '»', 'sec-rail-unhide',
        (b) => _secQuitarCondicion(marcaCond, b));
    }
    mk('<i class="fa-solid fa-trash" aria-hidden="true"></i>', 'Eliminar sección «' + sec.titulo + '»', 'sec-rail-delete', (b, row) => secManageAbrirDelete(row, sec));

    row.append(meta, tools);
    host.appendChild(row);
  });
}

// Renombrar inline desde la lista de gestión (mismo flujo que el menú de gestionar).
function secManageAbrirRename(row, sec) {
  let form = row.querySelector('.sec-rail-rename-form');
  if (form) { form.remove(); return; }         // toggle
  form = div('sec-rail-rename-form');
  const inp = document.createElement('input');
  inp.type = 'text'; inp.maxLength = 60; inp.value = sec.nombre || sec.titulo;
  inp.setAttribute('aria-label', 'Nuevo nombre de la sección');
  const ok = document.createElement('button');
  ok.type = 'button'; ok.className = 'btn-propose sec-rm-ok'; ok.textContent = 'Guardar';
  const cancel = document.createElement('button');
  cancel.type = 'button'; cancel.className = 'btn-pc sec-rm-cancel'; cancel.textContent = 'Cancelar';
  form.append(inp, ok, cancel);
  row.appendChild(form);
  inp.focus(); inp.select();
  const run = async () => {
    const nuevo = inp.value.trim();
    if (!nuevo) { inp.focus(); return; }
    ok.disabled = true; ok.textContent = 'Guardando…';
    await renombrarSeccion(sec.nombre || sec.titulo, nuevo);
  };
  ok.addEventListener('click', run);
  cancel.addEventListener('click', () => form.remove());
  inp.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); run(); }
    if (e.key === 'Escape') form.remove();
  });
}

// Eliminar inline desde la lista de gestión (aviso claro, dos pasos).
function secManageAbrirDelete(row, sec) {
  let box = row.querySelector('.sec-rail-del-confirm');
  if (box) { box.remove(); return; }
  const nPreg = sec.items.filter(it => !(it.q.config && it.q.config.esEncabezado)).length;
  box = div('sec-rail-del-confirm');
  box.innerHTML =
    `<div class="sec-rail-del-txt">¿Eliminar la <b>sección «${esc(sec.titulo)}»</b>? ` +
    (nPreg
      ? `Sus <b>${nPreg}</b> pregunta${nPreg === 1 ? '' : 's'} NO se borran: pasarán a «Sin sección».`
      : 'Solo se eliminará su marca del raíl (la sección está vacía).') +
    ` Se aplica para todo el grupo.</div>` +
    '<div class="sec-rail-del-actions">' +
      '<button type="button" class="btn-pc sec-rd-cancel">Cancelar</button>' +
      '<button type="button" class="btn-pc btn-pc-contra sec-rd-ok">Sí, eliminar sección</button>' +
    '</div>';
  row.appendChild(box);
  box.querySelector('.sec-rd-cancel').addEventListener('click', () => box.remove());
  box.querySelector('.sec-rd-ok').addEventListener('click', async e => {
    const okBtn = box.querySelector('.sec-rd-ok');
    okBtn.disabled = true; okBtn.textContent = 'Eliminando…';
    await eliminarSeccion(sec.nombre || sec.titulo);
  });
}
