// ── RENDER Y GESTIÓN CRUD DEL ESQUEMA DE PREGUNTAS (js/questions.js) ────────

function cardFor(qid) {
  return [...document.querySelectorAll('#questions-container > .card')]
    .find(c => c.dataset.qid === qid) || null;
}

function findItem(root, val) {
  return [...root.querySelectorAll('[data-val]')].find(e => e.dataset.val === val) || null;
}

// Tarjeta «marca» de sección (textarea con config.esEncabezado): se pinta
// como un encabezado decorativo, sin controles de respuesta ni edición.
function secIsHeaderCard(q) {
  return !!(q && q.config && q.config.esEncabezado && q.tipo === 'textarea');
}

function buildSectionHeaderCard(q, idx) {
  const card = document.createElement('div');
  card.className = 'card sec-section-header';
  card.dataset.qid = q.id;
  card.state = {};
  card.dataset.cfg = JSON.stringify(q.config || {});
  const num = String(idx + 1).padStart(2, '0');
  card.innerHTML = `<div class="sec-section-title"><span class="sec-section-num">${num}</span>` +
    `<span class="q-label-text">${esc(q.label)}</span></div>`;
  return card;
}

function buildQuestionCard(q, idx) {
  const type = TIPOS[q.tipo];
  if (!type) return null;
  if (secIsHeaderCard(q)) return buildSectionHeaderCard(q, idx);

  const card = document.createElement('div');
  card.className = 'card';
  card.dataset.qid = q.id;
  card.state = {};
  card.dataset.cfg = JSON.stringify(q.config || {});

  const header = div('card-title-row');
  const title  = div('card-title');
  title.style.marginBottom = '0';
  title.innerHTML = `<span class="num">${idx + 1}</span> <span class="q-label-text">${esc(q.label)}</span>`;

  const rightHeader = div();
  rightHeader.style.cssText = 'display:inline-flex;align-items:center;gap:8px;flex-shrink:0';

  if (q.tipo !== 'textarea') {
    const btnSkip = document.createElement('button');
    btnSkip.type = 'button';
    btnSkip.className = 'btn-skip-q';
    const isSkipped = typeof skippedQuestions !== 'undefined' && skippedQuestions.has(q.id);
    btnSkip.setAttribute('aria-pressed', isSkipped ? 'true' : 'false');
    btnSkip.title = 'Omitir esta pregunta (no se enviará respuesta)';
    btnSkip.innerHTML = isSkipped
      ? '<i class="fa-solid fa-eye" aria-hidden="true"></i> <span>Responder</span>'
      : '<i class="fa-solid fa-forward-step" aria-hidden="true"></i> <span>Pasar</span>';
    btnSkip.addEventListener('click', () => {
      if (typeof toggleSkipQuestion === 'function') toggleSkipQuestion(q.id);
    });
    rightHeader.appendChild(btnSkip);
    if (isSkipped) card.classList.add('is-skipped');
  }

  const actions = div('card-q-actions');
  const btnEdit = document.createElement('button');
  btnEdit.type = 'button'; btnEdit.className = 'btn-icon-subtle'; btnEdit.title = 'Editar pregunta'; btnEdit.innerHTML = '<i class="fa-solid fa-pen" aria-hidden="true"></i>';
  const btnDel  = document.createElement('button');
  btnDel.type  = 'button'; btnDel.className  = 'btn-icon-subtle danger'; btnDel.title = 'Eliminar pregunta'; btnDel.innerHTML = '<i class="fa-solid fa-trash" aria-hidden="true"></i>';

  const mkMove = (txt, title, dir) => {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'btn-icon-subtle'; b.title = title; b.innerHTML = txt;
  b.addEventListener('click', () => moverPregunta(q.id, dir));
  return b;
  };
  actions.append(mkMove('<i class="fa-solid fa-arrow-up" aria-hidden="true"></i>', 'Subir', -1), mkMove('<i class="fa-solid fa-arrow-down" aria-hidden="true"></i>', 'Bajar', 1), btnEdit, btnDel);
  rightHeader.appendChild(actions);
  header.append(title, rightHeader);
  card.appendChild(header);

  if (q.tipo !== 'textarea') {
    const skipBar = div('q-skipped-bar');
    skipBar.innerHTML = '<span><i class="fa-solid fa-forward-step" aria-hidden="true"></i> Has pasado de esta pregunta · No se enviará respuesta</span>' +
      '<button type="button" class="btn-pc btn-unskip-q">Responder pregunta</button>';
    skipBar.querySelector('.btn-unskip-q').addEventListener('click', () => {
      if (typeof toggleSkipQuestion === 'function') toggleSkipQuestion(q.id, false);
    });
    card.appendChild(skipBar);
  }

  if (q.tipo !== 'textarea' && q.config && q.config.descripcion) {
      const d = div('q-desc md-content'); 
      d.innerHTML = renderMarkdown(q.config.descripcion); 
      card.appendChild(d);
  }

  // Panel inline para editar título / configuración de la pregunta
  const editBox = div('q-edit-inline');
  editBox.style.display = 'none';
  const cfg = q.config || {};
  editBox.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:8px;width:100%">
      <label style="font-size:0.78rem;color:var(--muted)">Título de la pregunta</label>
      <input type="text" class="inp-edit-q-label" value="${esc(q.label)}" maxlength="200">
      ${q.tipo === 'probabilidad-opcion' ? `<label><input type="checkbox" class="inp-eq-modo-casas" ${cfg.modoCasas === true ? 'checked' : ''}> Las opciones son alojamientos</label>` : ''}
      ${q.tipo === 'slider' ? `
        <label>Función matemática <select class="inp-eq-role"><option value="preferencia" ${DecisionModel.role(q)!=='presupuesto'?'selected':''}>Magnitud genérica</option><option value="presupuesto" ${DecisionModel.role(q)==='presupuesto'?'selected':''}>Presupuesto por persona</option></select></label>
        <div class="slider-config" style="margin-top:4px">
          <div><label>Mínimo</label><input type="number" class="inp-eq-min" value="${cfg.min ?? 10}"></div>
          <div><label>Máximo</label><input type="number" class="inp-eq-max" value="${cfg.max ?? 500}"></div>
          <div><label>Paso</label><input type="number" class="inp-eq-step" value="${cfg.step ?? 10}"></div>
        </div>
      ` : ''}

      ${q.tipo === 'horarios' ? `
        <label style="font-size:0.78rem;color:var(--muted)">Duración ideal del plan (h)</label>
        <input type="number" class="inp-eq-dur" value="${cfg.duracionIdeal ?? 3}" min="1" max="12">
        <label style="font-size:0.78rem;color:var(--muted)">Franjas horarias (afectan a todo el grupo)</label>
        <div class="eq-franjas-host"></div>
      ` : ''}
      <label style="font-size:0.78rem;color:var(--muted)">Descripción / texto explicativo (opcional)</label>
        <textarea class="inp-edit-q-desc" rows="2" maxlength="500" placeholder="Texto que verá el grupo bajo el título">${esc(cfg.descripcion || '')}</textarea>
      ${(() => {
        // Selector de sección: agrupa esta pregunta en una existente o crea
        // una nueva al escribir un nombre nuevo (se persiste en config.seccion
        // vía edit_pregunta, que acepta config libre).
        const nombres = (typeof nombresDeSecciones === 'function' ? nombresDeSecciones() : []);
        const actual = String(cfg.seccion || '');
        const opts = ['<option value="">Sin sección (aparece suelta en el raíl)</option>']
          .concat(nombres.map(n => `<option value="${esc(n)}"${n === actual ? ' selected' : ''}>${esc(n)}</option>`));
        if (actual && !nombres.includes(actual))
          opts.push(`<option value="${esc(actual)}" selected>${esc(actual)} (nueva)</option>`);
        return `<label style="font-size:0.78rem;color:var(--muted)">Sección (agrupa esta pregunta en el raíl)</label>
          <select class="inp-eq-seccion">${opts.join('')}</select>
          <input type="text" class="inp-eq-seccion-nombre" maxlength="60" placeholder="Nombre de la sección nueva…" style="display:none">`;
      })()}
      <div class="cond-editor-host q-cond-host"></div>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:4px">
        <button type="button" class="btn-pc btn-cancel-eq">Cancelar</button>
        <button type="button" class="btn-propose btn-save-eq" style="padding:6px 14px;font-size:0.8rem">Guardar cambios</button>
      </div>
    </div>
  `;
  card.appendChild(editBox);
  const editRoute=q.config?.routeStudy?routeConfigEditor(null,editBox,q.config.routeStudy):null;
  // El desplegable de sección muestra un campo de texto para crear una nueva.
  const selSec = editBox.querySelector('.inp-eq-seccion');
  const inpSec = editBox.querySelector('.inp-eq-seccion-nombre');
  if (selSec && inpSec) {
    const __newVal = '__nueva__';
    const optNueva = document.createElement('option');
    optNueva.value = __newVal;
    optNueva.textContent = '+ Crear sección nueva…';
    selSec.appendChild(optNueva);
    const syncSecField = () => {
      inpSec.style.display = selSec.value === __newVal ? '' : 'none';
      if (selSec.value !== __newVal) inpSec.value = '';
    };
    selSec.addEventListener('change', syncSecField);
    syncSecField();
  }
  let getFr = null;
  if (q.tipo === 'horarios') getFr = buildFranjasEditor(editBox.querySelector('.eq-franjas-host'), getFranjas(q));
  // Editor de la condición «mostrar solo si…» (secciones.js): pregunta de origen
  // + operador + valor. Se pinta cuando el panel se abre, con el estado actual.
  let getCond = null;
  const condHost = editBox.querySelector('.q-cond-host');
  const toggleEditBox = () => {
    const opening = editBox.style.display === 'none';
    editBox.style.display = opening ? 'flex' : 'none';
    if (opening && condHost && typeof buildCondEditor === 'function') {
      const current = schema.find(x => x.id === q.id) || q;
      getCond = buildCondEditor(condHost, schema, q.id, current.config?.mostrarSi);
    }
  };

  btnEdit.addEventListener('click', toggleEditBox);
  editBox.querySelector('.btn-cancel-eq').addEventListener('click', () => {
    editBox.style.display = 'none';
  });
  editBox.querySelector('.btn-save-eq').addEventListener('click', async () => {
    const newLabel = editBox.querySelector('.inp-edit-q-label').value.trim();
    if (!newLabel || !user) return;
    let newCfg = Object.assign({}, q.config || {});
    if(editRoute){try{newCfg.routeStudy=editRoute.read();}catch(e){showStatus(e.message,"err");return;}}
    if (q.tipo === 'probabilidad-opcion') newCfg.modoCasas = editBox.querySelector('.inp-eq-modo-casas').checked;
    if (q.tipo === 'slider') {
      newCfg.min  = Number(editBox.querySelector('.inp-eq-min').value);
      newCfg.max  = Number(editBox.querySelector('.inp-eq-max').value);
      newCfg.step = Number(editBox.querySelector('.inp-eq-step').value) || 1;
      newCfg.modelRole=editBox.querySelector('.inp-eq-role').value;
      if(newCfg.modelRole==='presupuesto'){newCfg.unit=' €';newCfg.dual=true;}
      else if(DecisionModel.role(q)==='presupuesto'){delete newCfg.unit;newCfg.dual=false;}
      if(!Number.isFinite(newCfg.min)||!Number.isFinite(newCfg.max)||!(newCfg.max>newCfg.min)||!(newCfg.step>0)||(newCfg.modelRole==='presupuesto'&&newCfg.min<0)){showStatus('Rango inválido','err');return;}
    }
    if (q.tipo === 'horarios') {
      newCfg.franjas = getFr();
      if (!newCfg.franjas.length) { showStatus('Define al menos una franja válida', 'err'); return; }
      newCfg.duracionIdeal = Math.max(1, Math.min(12, Number(editBox.querySelector('.inp-eq-dur').value) || 3));
    }
    newCfg.descripcion = editBox.querySelector('.inp-edit-q-desc').value.trim();
    // Sección elegida en el desplegable (o nombre nuevo escrito a mano). Si
    // la sección nueva no tiene todavía tarjeta «marca», se crea aquí mismo.
    let secCambiada = false;
    if (selSec) {
      const secSel = selSec.value === '__nueva__' ? (inpSec.value || '').trim() : selSec.value;
      const actual = String((q.config && q.config.seccion) || '');
      if (secSel !== actual) {
        secCambiada = true;
        if (secSel) newCfg.seccion = secSel; else delete newCfg.seccion;

      }
    }
    // Condición de visibilidad: cualquier origen sin ciclos.
    if (getCond) {
      const cond = getCond.read();
      if (cond) {
        const errCond = typeof validarMostrarSi === 'function'
          ? validarMostrarSi(cond, schema.map(x=>x.id===q.id?{...x,config:newCfg}:x), q.id) : null;
        if (errCond) { showStatus(errCond, 'err', 6000); return; }
        newCfg.mostrarSi = cond;
      } else {
        delete newCfg.mostrarSi;
      }
    }
    const proposedSchema=schema.map(x=>x.id===q.id?{...x,config:newCfg}:x);
    if (cicloCondicion(proposedSchema,q.id)) { showStatus('La sección o condición elegida genera una dependencia circular.','err',6000); return; }
    const orderError=validatePresentationChange(proposedSchema);
    if(orderError){showStatus(orderError,'err',8000);return;}
    try {
      if(secCambiada&&newCfg.seccion&&!secHeaderPara(newCfg.seccion)){await crearSeccion(newCfg.seccion);if(!secHeaderPara(newCfg.seccion))throw Error('No se pudo crear la sección.');}
      await apiAuth({
        action: 'edit_pregunta',
        eid: user.eid, nombre: user.nombre, pinHash: user.pinHash,
        questionId: q.id, label: newLabel, config: newCfg,
      });
      q.label = newLabel;
      q.config = newCfg;
      saveDraft();
      renderAllQuestions();
      restoreDraft();
      // El raíl y las condiciones pueden haber cambiado (nuevo mostrarSi,
      // título de la fuente, sección…). Al cambiar de sección, además, el
      // usuario viaja a la sección destino para ver el resultado.
      if (typeof refreshSecciones === 'function') setTimeout(refreshSecciones, 0);
      if (secCambiada && typeof goToSectionDeNombre === 'function') {
        setTimeout(() => goToSectionDeNombre(newCfg.seccion || ''), 0);
      }
      showStatus('Pregunta actualizada', 'ok', 2500);
      pollOnce();
    } catch (e) {
      showStatus('No se pudo editar la pregunta: ' + e.message, 'err');
    }
  });

  // Panel de confirmación inline para eliminar la pregunta completa (sin window.confirm).
  // Texto correcto según el tipo de tarjeta: una marca de sección NO es una
  // «pregunta»: al borrarla se ofrece el flujo completo de eliminar-sección
  // (las preguntas agrupadas pasan a «Sin sección», no se borran).
  const delBox = div('q-edit-inline');
  delBox.style.display = 'none';
  delBox.style.borderColor = 'var(--accent)';
  const esMarca = secIsHeaderCard(q);
  const nMiembros = esMarca ? schema.filter(x =>
      x.config && !x.config.esEncabezado &&
      String(x.config.seccion || '').trim().toLowerCase() ===
      String(q.config.seccion || q.label).trim().toLowerCase()).length : 0;
  delBox.innerHTML = esMarca
    ? `<div class="inline-confirm-bar" style="width:100%;flex-direction:column;align-items:flex-start;gap:8px">
        <span>Esta tarjeta es la <b>marca de la sección «${esc(q.label)}»</b>, no una pregunta.</span>
        <span style="color:var(--muted);font-size:0.82rem">${nMiembros
          ? `Al eliminar la sección, sus <b>${nMiembros}</b> pregunta${nMiembros === 1 ? '' : 's'} pasarán a «Sin sección» (no se borran).`
          : 'La sección está vacía: solo desaparecerá su marca del raíl.'}</span>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button type="button" class="btn-pc btn-qdel-cancel">Cancelar</button>
          <button type="button" class="btn-pc btn-qdel-marca">Sí, borrar solo la marca</button>
          <button type="button" class="btn-pc btn-pc-contra btn-qdel-seccion">Eliminar sección completa</button>
        </div>
      </div>`
    : `<div class="inline-confirm-bar" style="width:100%">
        <span>¿Seguro que quieres eliminar la pregunta <b>«${esc(q.label)}»</b> para todo el grupo?</span>
        <div style="display:flex;gap:6px">
          <button type="button" class="btn-pc btn-qdel-cancel">Cancelar</button>
          <button type="button" class="btn-pc btn-pc-contra btn-qdel-confirm">Sí, eliminar pregunta</button>
        </div>
      </div>`;
  card.appendChild(delBox);

  btnDel.addEventListener('click', () => {
    editBox.style.display = 'none';
    delBox.style.display = delBox.style.display === 'none' ? 'flex' : 'none';
  });
  delBox.querySelector('.btn-qdel-cancel').addEventListener('click', () => {
    delBox.style.display = 'none';
  });

  if (esMarca) {
    // Borrar solo la marca: la agrupación por config.seccion sigue viva si
    // hay preguntas con ese nombre; si no, la sección desaparece del raíl.
    delBox.querySelector('.btn-qdel-marca').addEventListener('click', async () => {
      if (!user) return;
      const b = delBox.querySelector('.btn-qdel-marca');
      b.disabled = true; b.textContent = 'Borrando…';
      try {
        await apiAuth({
          action: 'delete_pregunta',
          eid: user.eid, nombre: user.nombre, pinHash: user.pinHash,
          questionId: q.id,
        });
        schema = schema.filter(x => x.id !== q.id);
        card.remove();
        showStatus('Marca de sección eliminada (las preguntas se conservan).', 'ok', 4000);
        if (typeof refreshSecciones === 'function') setTimeout(refreshSecciones, 0);
        pollOnce();
      } catch (e) {
        b.disabled = false; b.textContent = 'Sí, borrar solo la marca';
        showStatus('No se pudo borrar la marca: ' + e.message, 'err');
      }
    });
    // Flujo completo de borrar-sección (secciones.js): pasa las preguntas a
    // «Sin sección» con aviso claro y elimina la/s marca/s.
    delBox.querySelector('.btn-qdel-seccion').addEventListener('click', async () => {
      if (!user) return;
      const b = delBox.querySelector('.btn-qdel-seccion');
      b.disabled = true; b.textContent = 'Eliminando…';
      await eliminarSeccion(q.config.seccion || q.label);
    });
  } else {
    delBox.querySelector('.btn-qdel-confirm').addEventListener('click', async () => {
      if (!user) return;
      const cBtn = delBox.querySelector('.btn-qdel-confirm');
      cBtn.disabled = true;
      cBtn.textContent = 'Eliminando…';
      try {
        await apiAuth({
          action: 'delete_pregunta',
          eid: user.eid, nombre: user.nombre, pinHash: user.pinHash,
          questionId: q.id,
        });
        schema = schema.filter(x => x.id !== q.id);
        if (typeof skippedQuestions !== 'undefined') skippedQuestions.delete(q.id);
        card.remove();
        const container = $('questions-container');
        if (container) {
          const domOrder = [...container.querySelectorAll(':scope > .card')].map(c => c.dataset.qid).join();
          if (domOrder !== schema.map(q => q.id).join()) {
            schema.forEach(q => { const c = cardFor(q.id); if (c) container.appendChild(c); });
          }
        }
        renumberCards();
        // Si la pregunta eliminada era fuente de alguna condición, se limpia en
        // syncCondicionesTrasCambioEsquema() (vía pollOnce → polling.js).
        showStatus('Pregunta eliminada', 'ok', 2500);
        if (typeof refreshSecciones === 'function') setTimeout(refreshSecciones, 0);
        pollOnce();
      } catch (e) {
        cBtn.disabled = false;
        cBtn.textContent = 'Sí, eliminar pregunta';
        showStatus('No se pudo eliminar la pregunta: ' + e.message, 'err');
      }
    });
  }

  type.build(card, q);
  return card;
}

// Orden de presentación: cabecera primero y preguntas en orden del esquema.
// No se altera schema ni pos (las condiciones dependen del orden persistido).
// Se reutilizan nodos existentes para no perder respuestas ni controles.
function syncQuestionCardOrder() {
  const cont = $('questions-container');
  if (!cont) return;
  const cards = new Map([...cont.querySelectorAll(':scope > .card[data-qid]')].map(c => [c.dataset.qid, c]));
  const groups = typeof seccionesDelEsquema === 'function' ? seccionesDelEsquema() : [{items: schema.map(q => ({q}))}];
  const ordered = groups.flatMap(g => [
    ...g.items.filter(it => secIsHeaderCard(it.q)),
    ...g.items.filter(it => !secIsHeaderCard(it.q))
  ]).map(it => cards.get(it.q.id)).filter(Boolean);
  let cursor = cont.firstElementChild;
  for (const card of ordered) {
    if (card !== cursor) cont.insertBefore(card, cursor);
    cursor = card.nextElementSibling;
  }
  renumberCards();
}

function renumberCards() {
  const cards = document.querySelectorAll('#questions-container > .card[data-qid]');
  let n = 0;
  const secs = typeof seccionesDelEsquema === 'function' ? seccionesDelEsquema() : [];
  cards.forEach(c => {
    c.hidden = false;
    const isVisibleCard = c.style.display !== 'none';
    const num = c.querySelector('.card-title .num');
    if (num && isVisibleCard) num.textContent = ++n;
    const secNum = c.querySelector('.sec-section-num');
    if (secNum) {
      const i = secs.findIndex(sec => sec.items.some(it => it.q.id === c.dataset.qid));
      if (i >= 0) secNum.textContent = String(i + 1).padStart(2, '0');
    }
  });
}

function toggleSkipQuestion(qid, forceSkip) {
  if (typeof skippedQuestions === 'undefined') return;
  const skip = forceSkip !== undefined ? !!forceSkip : !skippedQuestions.has(qid);
  if (skip) skippedQuestions.add(qid);
  else skippedQuestions.delete(qid);
  const card = cardFor(qid);
  if (card) {
    card.classList.toggle('is-skipped', skip);
    const btn = card.querySelector('.btn-skip-q');
    if (btn) {
      btn.setAttribute('aria-pressed', skip ? 'true' : 'false');
      btn.innerHTML = skip
        ? '<i class="fa-solid fa-eye" aria-hidden="true"></i> <span>Responder</span>'
        : '<i class="fa-solid fa-forward-step" aria-hidden="true"></i> <span>Pasar</span>';
    }
  }
  if (typeof triggerSave === 'function') triggerSave();
}

function renderAllQuestions() {
  const container = $('questions-container');
  if (!container) return;
  container.innerHTML = '';

  if (!schema.length) {
    const empty = div('card');
    empty.dataset.emptyNotice = '1';
    empty.innerHTML = `
      <div class="card-title"><span class="num">✨</span> Encuesta en blanco</div>
      <p style="font-size:0.88rem;color:var(--muted)">
        Esta encuesta no tiene preguntas todavía. Pulsa <b>«+ Proponer una nueva pregunta al grupo»</b> justo debajo para añadir las secciones que necesitéis.
      </p>
    `;
    container.appendChild(empty);
    return;
  }

  schema.forEach((q, idx) => {
    const card = buildQuestionCard(q, idx);
    if (card) container.appendChild(card);
  });
  syncQuestionCardOrder();
  refreshAllPC();
}

function syncSchemaToDOM() {
  const container = $('questions-container');
  if (!container) return;

  // Quitar aviso de encuesta vacía si ya hay preguntas
  const emptyNotice = container.querySelector('[data-empty-notice]');
  if (emptyNotice && schema.length) emptyNotice.remove();

  // 1. Eliminar tarjetas de preguntas que ya no existen en `schema`
  const validQids = new Set(schema.map(q => q.id));
  [...container.querySelectorAll(':scope > .card')].forEach(c => {
    if (c.dataset.qid && !validQids.has(c.dataset.qid)) c.remove();
  });

  if (!schema.length) {
    renderAllQuestions();
    return;
  }

  // 2. Añadir o sincronizar cada pregunta
  schema.forEach((q, idx) => {
    const card = cardFor(q.id);
    if (!card) {
      const nueva = buildQuestionCard(q, idx);
      // Insertar en la posición del esquema (no al final): así el DOM sigue
      // el orden real cuando llegan tarjetas de otros usuarios vía polling.
      if (nueva) {
        const nextQ = schema[idx + 1];
        const nextEl = nextQ ? cardFor(nextQ.id) : null;
        if (nextEl && nextEl.parentElement === container) nextEl.before(nueva);
        else container.appendChild(nueva);
      }
      return;
    }
    // Si la tarjeta cambió a «marca» de sección (o viceversa), se reconstruye.
    if (secIsHeaderCard(q) !== !!card.querySelector('.sec-section-title')) {
      const nueva = buildQuestionCard(q, idx);
      if (nueva) card.replaceWith(nueva);
      return;
    }
    if ((q.tipo === 'horarios'||q.tipo==='radio'&&(q.config?.routeStudy||card.state?.routeFields)) && card.dataset.cfg !== JSON.stringify(q.config || {})) {
      const type=TIPOS[q.tipo], prev=type.read(card,q);
      const nueva = buildQuestionCard(q, idx);
      if (nueva) { card.replaceWith(nueva); type.write(nueva, q, prev); }
      return;
    }

    // Actualizar título si cambió
    const lblEl = card.querySelector('.q-label-text');
    if (lblEl && lblEl.textContent !== q.label) lblEl.textContent = q.label;

    if (secIsHeaderCard(q)) return;
    const desc = (q.config && q.config.descripcion) || '';
    let de = card.querySelector(':scope > .q-desc');
    if (desc) {
        if (!de) { 
            de = div('q-desc md-content'); 
            card.querySelector('.card-title-row').after(de); 
        }
        de.innerHTML = renderMarkdown(desc);
    } else if (de) de.remove();

    const type = TIPOS[q.tipo];
    if (!type || !type.addOption) return;

    // Eliminar opciones borradas
    const validOptVals = new Set((q.opciones || []).map(op => optVal(q, op)));
    [...card.querySelectorAll('[data-val]')].forEach(el => {
      if (!validOptVals.has(el.dataset.val)) el.remove();
    });

    // Añadir opciones nuevas (op puede ser objeto enriquecido {nombre, geo…};
    // addOption lo acepta tal cual y preserva los datos extra)
    (q.opciones || []).forEach(op => {
      const existing = findItem(card, optVal(q, op));
      if (!existing) type.addOption(card, q, op, false);
      else if (existing.dataset.optionRaw !== JSON.stringify(op)) {
        const prev = type.read(card, q);
        const fresh = type.addOption(card, q, op, false);
        if (fresh) { existing.replaceWith(fresh); type.write(card, q, prev); renumberCasas(fresh.parentElement); }
      }
    });
  });

  syncQuestionCardOrder();
}
function moveCardDom(qid, dir) { syncQuestionCardOrder(); }

async function moverPregunta(qid, dir) {
  const gs=QuestionOrder.groups(schema), g=gs.find(g=>g.items.some(q=>q.id===qid));
  if(!g)return;
  const qs=g.items.filter(q=>!q.config?.esEncabezado), i=qs.findIndex(q=>q.id===qid), j=i+dir;
  if(j>=0&&j<qs.length){
    const next=QuestionOrder.move(schema,qid,qs[j].id,dir>0);
    const err=validatePresentationChange(next);
    if(!err && canEditQuestionOrder()){
      try{
        if(await persistQuestionOrder(next)){showStatus('Orden actualizado','ok',2000);return;}
      }catch(e){showStatus(e.message,'err');return;}
    }
    openQuestionOrder(next);
  }
  else openQuestionOrder();
}
