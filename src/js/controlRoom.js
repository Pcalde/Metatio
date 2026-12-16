/* Sala de control privada del organizador (v17.7).
 * Solo visible y accesible para usuarios con rol de organizador en el servidor.
 * Nunca sobrescribe `respuestas` directas de los participantes.
 */
(function (root) {
  let crOwner = '';
  let crData = { profiles: [], delegated: [], vehicles: [], ledger: [] };
  let crAvailable = false;
  let crUsingLocal = false;
  let crBusy = false;
  let crReadVersion = 0;
  let crVersion = 0;
  let crError = '';

  const crState = {
    tab: 'overview',
    scopeMode: 'direct_only',
    search: '',
    filter: 'all',
    selectedKeys: new Set(),
    simAbsent: new Set(),
    ledgerFilterTraveler: '',
    ledgerFilterType: '',
    showVoided: false,
  };

  const CR_LOCAL_KEY = eid => `metatio:cr:v1:${eid}`;
  const numFmt = (v, d = 2) => Number(v || 0).toLocaleString('es-ES', { minimumFractionDigits: d === 0 ? 0 : undefined, maximumFractionDigits: d });
  const euro = v => `${Number(v || 0).toLocaleString('es-ES', { minimumFractionDigits: 0, maximumFractionDigits: 2 })} €`;

  const ATT_LABELS = {
    confirmed: 'Confirmado',
    likely: 'Probable',
    unsure: 'Dudoso',
    declined: 'No va',
    unknown: 'Sin confirmar',
  };
  const CAT_LABELS = {
    alojamiento: 'Alojamiento',
    gasolina: 'Gasolina',
    comidas: 'Comidas',
    transporte: 'Transporte / Peajes',
    actividades: 'Actividades',
    general: 'Otros',
  };
  const SPLIT_LABELS = {
    shared_attending: 'Repartir entre asistentes',
    per_person_attending: 'Importe por cada asistente',
    vehicle: 'Coche concreto (gasolina/peajes)',
    shared_selected: 'Repartir entre seleccionados',
    per_person_selected: 'Importe por cada seleccionado',
    single_traveler: 'Viajero concreto',
    none: 'Solo apunte global (sin reparto)',
  };

  function crKey() {
    return user ? `${user.eid}:${user.nombre.toLowerCase()}` : '';
  }

  function isMissingRpcError(err) {
    const m = String(err?.message || err || '');
    return /PGRST202|Could not find the function|HTTP 404|42883/i.test(m);
  }

  function loadLocalFallback(eid) {
    try {
      const raw = localStorage.getItem(CR_LOCAL_KEY(eid));
      if (!raw) return { profiles: [], delegated: [], vehicles: [], ledger: [] };
      const parsed = JSON.parse(raw);
      return {
        profiles: Array.isArray(parsed.profiles) ? parsed.profiles : [],
        delegated: Array.isArray(parsed.delegated) ? parsed.delegated : [],
        vehicles: Array.isArray(parsed.vehicles) ? parsed.vehicles : [],
        ledger: Array.isArray(parsed.ledger) ? parsed.ledger : [],
      };
    } catch (_) {
      return { profiles: [], delegated: [], vehicles: [], ledger: [] };
    }
  }

  function saveLocalFallback(eid, data) {
    try {
      localStorage.setItem(CR_LOCAL_KEY(eid), JSON.stringify(data));
    } catch (_) {}
  }

  function hasAnyDelegatedData() {
    if (!crData) return false;
    if ((crData.delegated || []).length > 0) return true;
    return (crData.profiles || []).some(p =>
      (p.attendance && p.attendance !== 'unknown') ||
      (p.budget_cap != null && p.budget_cap !== '')
    );
  }

  function getControlRoomProjection() {
    if (!user || typeof decisionOrganizer !== 'function' || !decisionOrganizer()) {
      return {
        respuestas,
        respondentes,
        scopeMode: 'direct_only',
        includesDelegated: false,
        includesEstimates: false,
        hasDelegatedData: false,
        version: 0,
        stats: {},
      };
    }
    const censusDir = typeof censusDirectory === 'function' ? censusDirectory() : [];
    const eff = root.ControlRoomModel.buildEffectiveDataset({
      schema,
      respuestas,
      respondentes,
      censusDir,
      controlRoom: crData,
      scopeMode: crState.scopeMode,
    });
    return {
      ...eff,
      hasDelegatedData: hasAnyDelegatedData(),
      version: crVersion,
    };
  }

  function getCurrentContext() {
    const censusDir = typeof censusDirectory === 'function' ? censusDirectory() : [];
    const travelers = root.ControlRoomModel.canonicalTravelerList(censusDir, respondentes, respuestas, crData.profiles);
    const effective = root.ControlRoomModel.buildEffectiveDataset({
      schema,
      respuestas,
      respondentes,
      censusDir,
      controlRoom: crData,
      scopeMode: crState.scopeMode,
    });
    const economics = root.ControlRoomModel.computeEconomics({
      travelers,
      vehicles: crData.vehicles,
      ledger: crData.ledger,
    });
    const alerts = root.ControlRoomModel.computeAlerts({
      travelers,
      effective,
      vehicles: crData.vehicles,
      economics,
    });
    return { censusDir, travelers, effective, vehicles: crData.vehicles || [], economics, alerts };
  }

  function updateControlBadges(ctx = null) {
    const org = typeof decisionOrganizer === 'function' && decisionOrganizer();
    const badges = ['count-control-alerts', 'count-control-alerts-side'].map($).filter(Boolean);
    if (!org || !user) {
      badges.forEach(b => { b.hidden = true; b.textContent = '0'; });
      return;
    }
    const c = ctx || getCurrentContext();
    const urgent = c.alerts.filter(a => a.severity === 'err' || a.severity === 'warn').length;
    badges.forEach(b => {
      b.hidden = urgent === 0;
      b.textContent = String(urgent);
      b.classList.toggle('has-alerts', urgent > 0);
    });
  }

  async function refreshControlRoom(force = false) {
    const key = crKey();
    const org = typeof decisionOrganizer === 'function' && decisionOrganizer();
    if (!key || !org) {
      crOwner = '';
      crData = { profiles: [], delegated: [], vehicles: [], ledger: [] };
      crAvailable = false;
      crUsingLocal = false;
      crError = '';
      updateControlBadges();
      return;
    }
    if (crOwner !== key) {
      crOwner = key;
      crData = { profiles: [], delegated: [], vehicles: [], ledger: [] };
      crAvailable = false;
      crUsingLocal = false;
      crBusy = false;
      crError = '';
    }
    if (crBusy && !force) return;
    crBusy = true;
    const version = ++crReadVersion;
    try {
      const data = await apiAuth({ action: 'get_control_room', ...user });
      if (key !== crKey() || version !== crReadVersion) return;
      const next = {
        profiles: Array.isArray(data.profiles) ? data.profiles : [],
        delegated: Array.isArray(data.delegated) ? data.delegated : [],
        vehicles: Array.isArray(data.vehicles) ? data.vehicles : [],
        ledger: Array.isArray(data.ledger) ? data.ledger : [],
      };
      const changed = JSON.stringify(next) !== JSON.stringify(crData) || !crAvailable || crUsingLocal;
      crData = next;
      crAvailable = true;
      crUsingLocal = false;
      crError = '';
      if (changed) {
        crVersion++;
        updateControlBadges();
        if (activeMode === 'control') renderControlRoom();
        if (activeMode === 'consensus' && crState.scopeMode !== 'direct_only' && typeof renderResultados === 'function') renderResultados();
      }
    } catch (e) {
      if (key !== crKey() || version !== crReadVersion) return;
      if (isMissingRpcError(e)) {
        crUsingLocal = true;
        crAvailable = true;
        crError = '';
        crData = loadLocalFallback(user.eid);
        crVersion++;
      } else {
        crError = e.message || String(e);
      }
      updateControlBadges();
      if (activeMode === 'control') renderControlRoom();
    } finally {
      if (version === crReadVersion) crBusy = false;
    }
  }

  // ── Persistencia unificada (Supabase RPC o respaldo local si aún no se aplicó SQL 001) ──
  async function crSaveProfile(travelerKey, data) {
    if (!user) return;
    if (crUsingLocal) {
      const idx = crData.profiles.findIndex(p => p.traveler_key === travelerKey);
      const row = { traveler_key: travelerKey, ...data, updated_by: user.nombre, updated_at: new Date().toISOString() };
      if (idx >= 0) crData.profiles[idx] = row; else crData.profiles.push(row);
      saveLocalFallback(user.eid, crData);
      crVersion++;
      updateControlBadges();
      renderControlRoom();
      return;
    }
    await apiAuth({ action: 'cr_upsert_profile', ...user, travelerKey, data });
    await refreshControlRoom(true);
  }

  async function crSaveDelegated(travelerKey, qid, data) {
    if (!user) return;
    if (crUsingLocal) {
      const idx = crData.delegated.findIndex(d => d.traveler_key === travelerKey && d.qid === qid);
      if (data === null) {
        if (idx >= 0) crData.delegated.splice(idx, 1);
      } else {
        const prevHist = idx >= 0 && Array.isArray(crData.delegated[idx].history) ? crData.delegated[idx].history : [];
        const nextHist = [{ ts: new Date().toISOString(), author: user.nombre, source: data.source, resolution: data.resolution, note: data.note || '' }, ...prevHist].slice(0, 20);
        const row = { traveler_key: travelerKey, qid, ...data, author: user.nombre, updated_at: new Date().toISOString(), history: nextHist };
        if (idx >= 0) crData.delegated[idx] = row; else crData.delegated.push(row);
      }
      saveLocalFallback(user.eid, crData);
      crVersion++;
      updateControlBadges();
      renderControlRoom();
      if (activeMode === 'consensus' && typeof renderResultados === 'function') renderResultados();
      return;
    }
    await apiAuth({ action: 'cr_upsert_delegated', ...user, travelerKey, qid, data });
    await refreshControlRoom(true);
  }

  async function crSaveVehicle(id, data) {
    if (!user) return;
    if (crUsingLocal) {
      const idx = id ? crData.vehicles.findIndex(v => String(v.id) === String(id)) : -1;
      if (data === null) {
        if (idx >= 0) crData.vehicles.splice(idx, 1);
      } else {
        const vid = id || ('local-' + Date.now() + '-' + Math.random().toString(16).slice(2, 6));
        const row = { id: vid, ...data, updated_by: user.nombre, updated_at: new Date().toISOString() };
        if (idx >= 0) crData.vehicles[idx] = row; else crData.vehicles.push(row);
      }
      saveLocalFallback(user.eid, crData);
      crVersion++;
      updateControlBadges();
      renderControlRoom();
      return;
    }
    await apiAuth({ action: 'cr_upsert_vehicle', ...user, id: id || null, data });
    await refreshControlRoom(true);
  }

  async function crSaveLedger(id, data) {
    if (!user) return;
    if (crUsingLocal) {
      const idx = id ? crData.ledger.findIndex(e => String(e.id) === String(id)) : -1;
      if (data === null || data?.void === true) {
        if (idx >= 0) {
          crData.ledger[idx].status = 'voided';
          crData.ledger[idx].voided_at = new Date().toISOString();
        }
      } else {
        const lid = id || ('local-' + Date.now() + '-' + Math.random().toString(16).slice(2, 6));
        const prev = idx >= 0 ? crData.ledger[idx] : {};
        const row = {
          ...prev,
          id: lid,
          ...data,
          author: prev.author || user.nombre,
          created_at: prev.created_at || new Date().toISOString(),
          updated_at: new Date().toISOString(),
          voided_at: null,
        };
        if (idx >= 0) crData.ledger[idx] = row; else crData.ledger.unshift(row);
      }
      saveLocalFallback(user.eid, crData);
      crVersion++;
      updateControlBadges();
      renderControlRoom();
      return;
    }
    await apiAuth({ action: 'cr_upsert_ledger', ...user, id: id || null, data });
    await refreshControlRoom(true);
  }

  async function crMigrateTravelerKey(fromKey, toKey) {
    if (!user || !fromKey || !toKey || fromKey === toKey) return;
    if (crUsingLocal) {
      crData.profiles.forEach(p => { if (p.traveler_key === fromKey) p.traveler_key = toKey; });
      crData.delegated.forEach(d => { if (d.traveler_key === fromKey) d.traveler_key = toKey; });
      crData.vehicles.forEach(v => {
        if (v.driver_key === fromKey) v.driver_key = toKey;
        if (Array.isArray(v.passenger_keys)) v.passenger_keys = v.passenger_keys.map(k => k === fromKey ? toKey : k);
      });
      crData.ledger.forEach(e => {
        if (e.traveler_key === fromKey) e.traveler_key = toKey;
        if (Array.isArray(e.target_keys)) e.target_keys = e.target_keys.map(k => k === fromKey ? toKey : k);
      });
      saveLocalFallback(user.eid, crData);
      crVersion++;
      return;
    }
    await apiAuth({ action: 'cr_migrate_traveler_key', ...user, fromKey, toKey });
  }

  async function syncLocalToServer() {
    if (!user || crUsingLocal) return;
    const local = loadLocalFallback(user.eid);
    const total = local.profiles.length + local.delegated.length + local.vehicles.length + local.ledger.length;
    if (!total) { showStatus('No hay datos locales pendientes de sincronizar.', 'info'); return; }
    for (const p of local.profiles) await apiAuth({ action: 'cr_upsert_profile', ...user, travelerKey: p.traveler_key, data: p });
    for (const d of local.delegated) await apiAuth({ action: 'cr_upsert_delegated', ...user, travelerKey: d.traveler_key, qid: d.qid, data: d });
    const vehMap = new Map();
    for (const v of local.vehicles) {
      const r = await apiAuth({ action: 'cr_upsert_vehicle', ...user, id: null, data: v });
      if (r?.id) vehMap.set(v.id, r.id);
    }
    for (const e of local.ledger) {
      const payload = { ...e, vehicle_id: e.vehicle_id && vehMap.has(e.vehicle_id) ? vehMap.get(e.vehicle_id) : null };
      await apiAuth({ action: 'cr_upsert_ledger', ...user, id: null, data: payload });
    }
    localStorage.removeItem(CR_LOCAL_KEY(user.eid));
    await refreshControlRoom(true);
    showStatus('Datos locales sincronizados correctamente con Supabase.', 'ok');
  }

  // ── Modal compartido ──────────────────────────────────────────────────────
  function closeCrModal() {
    const bd = $('cr-modal-backdrop');
    if (bd) {
      bd.hidden = true;
      bd.style.setProperty('display', 'none', 'important');
    }
    window._crSuppressDraftSave = false;
    $('cr-modal-body')?.replaceChildren();
  }

  function openCrModal(titleHtml, buildFn) {
    const bd = $('cr-modal-backdrop'), body = $('cr-modal-body'), head = $('cr-modal-title');
    if (!bd || !body) return;
    if (head) head.innerHTML = titleHtml;
    body.replaceChildren();
    bd.hidden = false;
    bd.style.removeProperty('display');
    buildFn(body, closeCrModal);
  }

  let modalBound = false;
  function bindCrModalChrome() {
    if (modalBound) return;
    modalBound = true;
    $('cr-modal-close')?.addEventListener('click', closeCrModal);
    $('cr-modal-backdrop')?.addEventListener('click', e => { if (e.target === e.currentTarget) closeCrModal(); });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && $('cr-modal-backdrop') && !$('cr-modal-backdrop').hidden) closeCrModal();
    });
  }

  // ── Formateo resumido de respuestas en matriz ─────────────────────────────
  function formatAnswerBrief(q, val) {
    if (root.ControlRoomModel.isEmptyAnswer(q, val)) return '—';
    if (q.tipo === 'disponibilidad') {
      if (val.noSe) return 'Sin concretar';
      const rs = val.rangos || [];
      if (!rs.length) return '—';
      const f = rs[0];
      const lbl = typeof fmtShortDate === 'function' ? `${fmtShortDate(f.desde)}–${fmtShortDate(f.hasta)}` : `${f.desde}–${f.hasta}`;
      return rs.length > 1 ? `${lbl} (+${rs.length - 1})` : lbl;
    }
    if (q.tipo === 'horarios') {
      if (val.noSe) return 'No sabe';
      const ds = val.disponibilidades || [];
      return ds.length ? `${ds.length} día(s) c/franja` : '—';
    }
    if (q.tipo === 'slider') {
      const unit = q.config?.unit ?? '';
      if (val.ideal != null && val.max != null && val.ideal !== val.max) return `${val.ideal}–${val.max}${unit}`;
      return `${val.max ?? val.ideal ?? val.value ?? '—'}${unit}`;
    }
    if (q.tipo === 'radio') {
      const estado = typeof val === 'object' ? val.estado : val;
      const op = (q.opciones || []).find(o => Esquema.optVal(q, o) === estado);
      const base = op ? Esquema.normalizeOption(q, op).label : String(estado || '—');
      const cs = Esquema.getRadioStepperConfig(q);
      if (cs && typeof val === 'object' && val[cs.key] != null && estado === cs.when) {
        return `${base} (${val[cs.key]})`;
      }
      return base;
    }
    if (q.tipo === 'voto-ponderado' && typeof val === 'object') {
      const entries = Object.entries(val).filter(([, s]) => Number(s) !== 0).sort((a, b) => Number(b[1]) - Number(a[1]));
      if (!entries.length) return '—';
      return entries.slice(0, 2).map(([k, s]) => `${k} (${s > 0 ? '+' + s : s})`).join(', ') + (entries.length > 2 ? ` +${entries.length - 2}` : '');
    }
    if (q.tipo === 'probabilidad-opcion' && typeof val === 'object') {
      const entries = Object.entries(val).filter(([, p]) => Number(p) > 0).sort((a, b) => Number(b[1]) - Number(a[1]));
      if (!entries.length) return 'Todo 0%';
      return entries.slice(0, 2).map(([k, p]) => `${k} ${Math.round(Number(p) * 100)}%`).join(', ');
    }
    if (Array.isArray(val)) {
      if (!val.length) return '—';
      const names = val.map(x => (typeof x === 'object' ? x.nombre : x)).filter(Boolean);
      return names.slice(0, 2).join(', ') + (names.length > 2 ? ` +${names.length - 2}` : '');
    }
    return String(val).slice(0, 40);
  }

  // ── Barra de alcance de datos dentro de Resultados/Soluciones ─────────────
  function renderControlScopeBar(host, proj) {
    if (!host || !user || typeof decisionOrganizer !== 'function' || !decisionOrganizer()) return;
    if (!proj?.hasDelegatedData && !crData.delegated.length && !crData.profiles.length) return;

    const bar = div('mt-cr-scope-bar' + (crState.scopeMode === 'with_estimates' ? ' is-estimates' : crState.scopeMode === 'with_communicated' ? ' is-delegated' : ''));
    const left = div('mt-cr-scope-info');
    left.innerHTML = `<i class="fa-solid fa-sliders" aria-hidden="true"></i> <span><b>Datos de Sala de control en cálculo:</b> ${
      crState.scopeMode === 'with_estimates'
        ? 'Incluye respuestas comunicadas y <strong>estimaciones privadas del organizador</strong> (solo visible para ti).'
        : crState.scopeMode === 'with_communicated'
          ? 'Incluye respuestas comunicadas al organizador (solo visible para ti).'
          : 'Solo respuestas enviadas directamente por los participantes.'
    }</span>`;

    const controls = div('mt-cr-scope-btns');
    for (const [mode, lbl] of [['direct_only', 'Solo directas'], ['with_communicated', '+ Comunicadas'], ['with_estimates', '+ Estimaciones']]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mt-cr-scope-btn' + (crState.scopeMode === mode ? ' active' : '');
      b.textContent = lbl;
      b.onclick = () => {
        crState.scopeMode = mode;
        if (typeof renderResultados === 'function') renderResultados();
        if (activeMode === 'control') renderControlRoom();
      };
      controls.append(b);
    }
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'mt-decision-jump-link';
    openBtn.textContent = 'Abrir Sala de control →';
    openBtn.onclick = () => { if (typeof switchMode === 'function') switchMode('control'); };
    controls.append(openBtn);
    bar.append(left, controls);
    host.prepend(bar);
  }

  // ── Editor de celda delegada (reutiliza widget real de types.js) ──────────
  function openDelegatedEditor(traveler, q) {
    const existingDel = crData.delegated.find(d =>
      (d.traveler_key === traveler.key || (traveler.account && d.traveler_key === traveler.account)) && d.qid === q.id
    ) || null;
    const directVal = traveler.directRow ? Esquema.extractAnswer(traveler.directRow.answers, q) : null;
    const hasDirect = !root.ControlRoomModel.isEmptyAnswer(q, directVal);
    const differs = hasDirect && existingDel && root.ControlRoomModel.valuesDiffer(q, directVal, existingDel.value);

    openCrModal(`<i class="fa-solid fa-pen-to-square" aria-hidden="true"></i> ${esc(traveler.label)} · ${esc(q.label)}`, (body, close) => {
      if (hasDirect) {
        const directBox = div('mt-cr-direct-ref' + (differs ? ' is-conflict' : ''));
        directBox.innerHTML = `
          <div><strong><i class="fa-solid fa-user-check" aria-hidden="true"></i> Respuesta directa del participante</strong><span>${esc(formatAnswerBrief(q, directVal))}</span></div>
          <small>${differs ? 'Hay una discrepancia respecto al registro del organizador. La app nunca sobrescribe ni suplanta la respuesta original.' : 'Coincide o sirve como referencia (nunca se sobrescribe).'}</small>
        `;
        body.append(directBox);
      }

      // Contenedor aislado del widget real de Metatio
      const widgetCard = document.createElement('div');
      widgetCard.className = 'card mt-cr-widget-card';
      widgetCard.state = {};
      widgetCard.dataset.cfg = JSON.stringify(q.config || {});
      widgetCard.dataset.qid = q.id;
      const widgetType = TIPOS[q.tipo];
      const initialVal = existingDel ? existingDel.value : (hasDirect ? directVal : null);

      window._crSuppressDraftSave = true;
      try {
        if (widgetType) {
          widgetType.build(widgetCard, q);
          if (initialVal != null) widgetType.write(widgetCard, q, initialVal);
        } else {
          widgetCard.textContent = 'Tipo de pregunta no soportado en editor rápido.';
        }
      } finally {
        window._crSuppressDraftSave = false;
      }
      body.append(widgetCard);

      // Metadatos de trazabilidad y resolución
      const meta = div('mt-cr-editor-meta');
      const srcVal = existingDel?.source || 'communicated';
      const resVal = existingDel?.resolution || 'unresolved';
      meta.innerHTML = `
        <div class="mt-cr-form-grid">
          <label>Procedencia del dato
            <select id="cr-del-source">
              <option value="communicated" ${srcVal === 'communicated' ? 'selected' : ''}>Comunicada al organizador (WhatsApp, llamada…)</option>
              <option value="estimated" ${srcVal === 'estimated' ? 'selected' : ''}>Estimación del organizador</option>
            </select>
          </label>
          <label>Resolución si difiere de respuesta directa
            <select id="cr-del-resolution">
              <option value="unresolved" ${resVal === 'unresolved' ? 'selected' : ''}>Dejar marcada discrepancia (prioridad directa)</option>
              <option value="prefer_direct" ${resVal === 'prefer_direct' ? 'selected' : ''}>Mantener respuesta directa del participante</option>
              <option value="prefer_delegated" ${resVal === 'prefer_delegated' ? 'selected' : ''}>Aplicar dato del organizador al motor</option>
            </select>
          </label>
        </div>
        <label style="display:block;margin-top:8px">Nota / motivo (opcional)
          <input type="text" id="cr-del-note" maxlength="400" placeholder="Ej. Me comentó el martes que sale a las 17:00…" value="${esc(existingDel?.note || '')}">
        </label>
      `;
      body.append(meta);

      if (existingDel?.history?.length) {
        const hist = document.createElement('details');
        hist.className = 'mt-tech-details';
        hist.innerHTML = `<summary>Historial de modificaciones (${existingDel.history.length})</summary>`;
        const list = div('mt-cr-history-list');
        for (const h of existingDel.history) {
          const item = div('mt-cr-history-row');
          item.textContent = `${h.ts ? new Date(h.ts).toLocaleString('es-ES') : ''} · ${h.author || 'Organizador'} · ${h.source === 'estimated' ? 'Estimación' : 'Comunicada'} (${h.resolution})${h.note ? ' — ' + h.note : ''}`;
          list.append(item);
        }
        hist.append(list);
        body.append(hist);
      }

      const actions = div('mt-cr-modal-actions');
      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'btn-propose';
      saveBtn.innerHTML = '<i class="fa-solid fa-check" aria-hidden="true"></i> Guardar registro';
      saveBtn.onclick = async () => {
        if (!widgetType) return;
        const val = widgetType.read(widgetCard, q);
        if (root.ControlRoomModel.isEmptyAnswer(q, val)) {
          showStatus('Introduce un valor válido o pulsa «Borrar registro delegado».', 'err');
          return;
        }
        const source = meta.querySelector('#cr-del-source').value;
        const resolution = meta.querySelector('#cr-del-resolution').value;
        const note = meta.querySelector('#cr-del-note').value.trim();
        saveBtn.disabled = true;
        try {
          await crSaveDelegated(traveler.key, q.id, {
            value: val,
            source,
            confidence: source === 'estimated' ? 'estimated' : 'confirmed',
            resolution,
            note,
          });
          close();
          showStatus(`Registro guardado para ${traveler.label}.`, 'ok');
        } catch (e) {
          saveBtn.disabled = false;
          showStatus(e.message || String(e), 'err');
        }
      };
      actions.append(saveBtn);

      if (existingDel) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn-pc';
        delBtn.innerHTML = '<i class="fa-solid fa-trash" aria-hidden="true"></i> Borrar registro delegado';
        delBtn.onclick = async () => {
          delBtn.disabled = true;
          try {
            await crSaveDelegated(traveler.key, q.id, null);
            close();
            showStatus('Registro delegado eliminado (la respuesta directa no cambia).', 'ok');
          } catch (e) {
            delBtn.disabled = false;
            showStatus(e.message || String(e), 'err');
          }
        };
        actions.append(delBtn);
      }

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn-pc';
      cancelBtn.textContent = 'Cancelar';
      cancelBtn.onclick = close;
      actions.append(cancelBtn);
      body.append(actions);
    });
  }

  // ── Ficha individual del viajero ──────────────────────────────────────────
  function openTravelerDrawer(traveler, ctx) {
    const prof = traveler.profile || {};
    const ecoRow = ctx.economics.byTraveler.find(r => r.travelerKey === traveler.key);
    const freeAccounts = ctx.censusDir.filter(c => !c.id && c.account);

    openCrModal(`<i class="fa-solid fa-id-card" aria-hidden="true"></i> Ficha de ${esc(traveler.label)}`, (body, close) => {
      const form = div('mt-cr-drawer-section');
      form.innerHTML = `
        <div class="mt-cr-form-grid">
          <label>Asistencia
            <select id="cr-p-att">
              ${Object.entries(ATT_LABELS).map(([k, l]) => `<option value="${k}" ${(prof.attendance || 'unknown') === k ? 'selected' : ''}>${l}</option>`).join('')}
            </select>
          </label>
          <label>Fiabilidad asistencia
            <select id="cr-p-attsrc">
              <option value="confirmed" ${prof.attendance_source === 'confirmed' ? 'selected' : ''}>Confirmado por el viajero</option>
              <option value="estimated" ${prof.attendance_source === 'estimated' ? 'selected' : ''}>Estimado por organizador</option>
              <option value="unknown" ${!prof.attendance_source || prof.attendance_source === 'unknown' ? 'selected' : ''}>Desconocido</option>
            </select>
          </label>
          <label>Tope presupuesto (€)
            <input type="number" id="cr-p-cap" min="0" step="1" value="${prof.budget_cap != null ? esc(prof.budget_cap) : ''}" placeholder="Ej. 150">
          </label>
          <label>Fiabilidad presupuesto
            <select id="cr-p-bsrc">
              <option value="confirmed" ${prof.budget_source === 'confirmed' ? 'selected' : ''}>Confirmado</option>
              <option value="estimated" ${prof.budget_source === 'estimated' ? 'selected' : ''}>Estimado</option>
              <option value="unknown" ${!prof.budget_source || prof.budget_source === 'unknown' ? 'selected' : ''}>Desconocido</option>
            </select>
          </label>
          <label>Salida / Llegada ida
            <input type="text" id="cr-p-arr" maxlength="40" value="${esc(prof.arrival_at || '')}" placeholder="Ej. Vie 18:30">
          </label>
          <label>Salida vuelta
            <input type="text" id="cr-p-dep" maxlength="40" value="${esc(prof.departure_at || '')}" placeholder="Ej. Dom 17:00">
          </label>
          <label>Punto de partida
            <input type="text" id="cr-p-orig" maxlength="160" value="${esc(prof.origin_text || '')}" placeholder="Ciudad o punto">
          </label>
          <label>Destino específico (si difiere)
            <input type="text" id="cr-p-dest" maxlength="160" value="${esc(prof.dest_text || '')}" placeholder="Opcional">
          </label>
          <label>Rol en transporte
            <select id="cr-p-trole">
              <option value="" ${!prof.transport_role ? 'selected' : ''}>Sin definir</option>
              <option value="driver" ${prof.transport_role === 'driver' ? 'selected' : ''}>Conductor (lleva coche)</option>
              <option value="passenger" ${prof.transport_role === 'passenger' ? 'selected' : ''}>Necesita plaza</option>
              <option value="independent" ${prof.transport_role === 'independent' ? 'selected' : ''}>Por su cuenta</option>
            </select>
          </label>
          <label>Plazas coche (si conduce)
            <input type="number" id="cr-p-tseats" min="0" max="60" step="1" value="${prof.transport_seats != null ? esc(prof.transport_seats) : ''}" placeholder="4">
          </label>
        </div>
        <label style="display:block;margin-top:8px">Notas de transporte / compatibilidades
          <input type="text" id="cr-p-tnotes" maxlength="500" value="${esc(prof.transport_notes || '')}" placeholder="Ej. Va en el coche de Ana; no puede antes de las 17:00">
        </label>
        <label style="display:block;margin-top:8px">Observaciones privadas del organizador
          <textarea id="cr-p-notes" rows="2" maxlength="1000" placeholder="Alergias, recordatorios, detalles personales…">${esc(prof.notes || '')}</textarea>
        </label>
      `;
      const saveProfBtn = document.createElement('button');
      saveProfBtn.type = 'button';
      saveProfBtn.className = 'btn-propose';
      saveProfBtn.style.marginTop = '10px';
      saveProfBtn.innerHTML = '<i class="fa-solid fa-floppy-disk" aria-hidden="true"></i> Guardar ficha';
      saveProfBtn.onclick = async () => {
        saveProfBtn.disabled = true;
        try {
          await crSaveProfile(traveler.key, {
            attendance: form.querySelector('#cr-p-att').value,
            attendance_source: form.querySelector('#cr-p-attsrc').value,
            budget_cap: form.querySelector('#cr-p-cap').value,
            budget_source: form.querySelector('#cr-p-bsrc').value,
            arrival_at: form.querySelector('#cr-p-arr').value.trim(),
            departure_at: form.querySelector('#cr-p-dep').value.trim(),
            origin_text: form.querySelector('#cr-p-orig').value.trim(),
            dest_text: form.querySelector('#cr-p-dest').value.trim(),
            transport_role: form.querySelector('#cr-p-trole').value,
            transport_seats: form.querySelector('#cr-p-tseats').value,
            transport_notes: form.querySelector('#cr-p-tnotes').value.trim(),
            notes: form.querySelector('#cr-p-notes').value.trim(),
          });
          close();
          showStatus(`Ficha de ${traveler.label} guardada.`, 'ok');
        } catch (e) {
          saveProfBtn.disabled = false;
          showStatus(e.message || String(e), 'err');
        }
      };
      form.append(saveProfBtn);
      body.append(form);

      // Vincular con cuenta del viaje si está en censo sin cuenta
      if (!traveler.hasAccount && traveler.censusId && freeAccounts.length) {
        const linkBox = div('mt-cr-drawer-section');
        linkBox.innerHTML = '<h4><i class="fa-solid fa-link" aria-hidden="true"></i> Vincular con cuenta registrada</h4><p class="mt-work-note">Conserva todas las respuestas delegadas, vehículos y pagos registrados bajo este viajero.</p>';
        const row = div('mt-cr-inline-row');
        const sel = document.createElement('select');
        sel.append(new Option('Elegir cuenta…', ''));
        freeAccounts.forEach(a => sel.append(new Option(a.account, a.account)));
        const btnLink = document.createElement('button');
        btnLink.type = 'button';
        btnLink.className = 'btn-pc';
        btnLink.textContent = 'Vincular cuenta';
        btnLink.onclick = async () => {
          if (!sel.value) return;
          btnLink.disabled = true;
          try {
            const cData = typeof censusCurrent === 'function' ? censusCurrent() : null;
            if (!cData) throw new Error('Actualiza el censo antes de vincular.');
            await apiAuth({ action: 'edit_census', ...user, operation: 'link', data: { id: traveler.censusId, account: sel.value }, revision: cData.revision });
            await crMigrateTravelerKey(sel.value, traveler.key);
            if (typeof refreshCensus === 'function') await refreshCensus(true);
            await refreshControlRoom(true);
            close();
            showStatus(`${traveler.label} vinculado a la cuenta ${sel.value}.`, 'ok');
          } catch (e) {
            btnLink.disabled = false;
            showStatus(e.message || String(e), 'err');
          }
        };
        row.append(sel, btnLink);
        linkBox.append(row);
        body.append(linkBox);
      }

      // Respuestas del cuestionario
      const ansSec = div('mt-cr-drawer-section');
      ansSec.innerHTML = '<h4><i class="fa-solid fa-list-check" aria-hidden="true"></i> Respuestas en el cuestionario</h4>';
      for (const q of schema.filter(x => !x.config?.esEncabezado && x.tipo !== 'textarea')) {
        const directVal = traveler.directRow ? Esquema.extractAnswer(traveler.directRow.answers, q) : null;
        const delRec = crData.delegated.find(d => (d.traveler_key === traveler.key || (traveler.account && d.traveler_key === traveler.account)) && d.qid === q.id);
        const r = div('mt-cr-drawer-qrow');
        const activeVal = delRec ? delRec.value : directVal;
        const badge = delRec ? (delRec.source === 'estimated' ? 'Est' : 'Com') : !root.ControlRoomModel.isEmptyAnswer(q, directVal) ? 'Dir' : '—';
        r.innerHTML = `<div><strong>${esc(q.label)}</strong><small>${esc(formatAnswerBrief(q, activeVal))}</small></div><span class="mt-cr-prov ${badge.toLowerCase()}">${badge}</span>`;
        const ed = document.createElement('button');
        ed.type = 'button';
        ed.className = 'btn-pc';
        ed.textContent = 'Editar';
        ed.onclick = () => openDelegatedEditor(traveler, q);
        r.append(ed);
        ansSec.append(r);
      }
      body.append(ansSec);

      // Resumen económico personal
      if (ecoRow) {
        const paySec = div('mt-cr-drawer-section');
        paySec.innerHTML = `
          <h4><i class="fa-solid fa-wallet" aria-hidden="true"></i> Situación económica privada</h4>
          <div class="mt-cr-mini-kpis">
            <div><small>Cuota prevista</small><strong>${euro(ecoRow.estimatedShare)}</strong></div>
            <div><small>Comprometida</small><strong>${euro(ecoRow.committedShare)}</strong></div>
            <div><small>Pagado neto</small><strong>${euro(ecoRow.paidNet)}</strong></div>
            <div><small>Pendiente</small><strong>${euro(ecoRow.pendingEstimated)}</strong></div>
          </div>
        `;
        const addPay = document.createElement('button');
        addPay.type = 'button';
        addPay.className = 'btn-propose';
        addPay.innerHTML = '<i class="fa-solid fa-plus" aria-hidden="true"></i> Registrar pago / devolución';
        addPay.onclick = () => openQuickPaymentModal(traveler, ecoRow.pendingEstimated > 0 ? ecoRow.pendingEstimated : 0, 'payment_received');
        paySec.append(addPay);
        body.append(paySec);
      }
    });
  }

  // ── Modal rápido de pago / devolución ─────────────────────────────────────
  function openQuickPaymentModal(traveler, defaultAmount = 0, entryType = 'payment_received') {
    const isRefund = entryType === 'refund';
    openCrModal(
      `<i class="fa-solid ${isRefund ? 'fa-rotate-left' : 'fa-coins'}" aria-hidden="true"></i> ${isRefund ? 'Registrar devolución' : 'Registrar pago recibido'} · ${esc(traveler.label)}`,
      (body, close) => {
        const box = div('mt-cr-form-grid');
        box.innerHTML = `
          <label>Importe (€)
            <input type="number" id="cr-pay-amt" min="0" step="0.01" value="${defaultAmount > 0 ? Number(defaultAmount).toFixed(2) : ''}" placeholder="0.00">
          </label>
          <label>Concepto
            <input type="text" id="cr-pay-title" maxlength="160" value="${isRefund ? 'Devolución a ' + esc(traveler.label) : 'Pago de ' + esc(traveler.label)}">
          </label>
          <label>Método
            <select id="cr-pay-method">
              <option value="Bizum">Bizum</option>
              <option value="Transferencia">Transferencia</option>
              <option value="Efectivo">Efectivo</option>
              <option value="Tarjeta / Otro">Tarjeta / Otro</option>
            </select>
          </label>
          <label>Fecha
            <input type="date" id="cr-pay-date" value="${hoyLocal()}">
          </label>
        `;
        body.append(box);
        const noteWrap = div();
        noteWrap.style.marginTop = '8px';
        noteWrap.innerHTML = '<label>Nota (opcional)<input type="text" id="cr-pay-note" maxlength="400" placeholder="Ej. Señal casa rural / Pago parcial 1"></label>';
        body.append(noteWrap);

        const acts = div('mt-cr-modal-actions');
        const save = document.createElement('button');
        save.type = 'button';
        save.className = 'btn-propose';
        save.textContent = isRefund ? 'Guardar devolución' : 'Guardar pago';
        save.onclick = async () => {
          const amt = Number(body.querySelector('#cr-pay-amt').value);
          if (!Number.isFinite(amt) || amt <= 0) { showStatus('Indica un importe mayor que 0.', 'err'); return; }
          save.disabled = true;
          try {
            await crSaveLedger(null, {
              entry_type: entryType,
              category: 'pago',
              title: body.querySelector('#cr-pay-title').value.trim() || (isRefund ? 'Devolución' : 'Pago'),
              amount: amt,
              status: 'paid',
              split_mode: 'none',
              traveler_key: traveler.key,
              paid_by: 'traveler',
              method: body.querySelector('#cr-pay-method').value,
              occurred_on: body.querySelector('#cr-pay-date').value || hoyLocal(),
              notes: body.querySelector('#cr-pay-note').value.trim(),
            });
            close();
            showStatus(`${isRefund ? 'Devolución' : 'Pago'} registrado para ${traveler.label}.`, 'ok');
          } catch (e) {
            save.disabled = false;
            showStatus(e.message || String(e), 'err');
          }
        };
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'btn-pc';
        cancel.textContent = 'Cancelar';
        cancel.onclick = close;
        acts.append(save, cancel);
        body.append(acts);
      }
    );
  }

  // ── Modal de edición/creación de vehículo ─────────────────────────────────
  function openVehicleModal(veh, ctx) {
    const isNew = !veh;
    const paxSet = new Set(veh?.passenger_keys || []);
    openCrModal(`<i class="fa-solid fa-car-side" aria-hidden="true"></i> ${isNew ? 'Nuevo vehículo' : 'Editar vehículo: ' + esc(veh.name)}`, (body, close) => {
      const grid = div('mt-cr-form-grid');
      grid.innerHTML = `
        <label>Nombre del coche
          <input type="text" id="cr-v-name" maxlength="80" value="${esc(veh?.name || '')}" placeholder="Ej. Coche de Ana">
        </label>
        <label>Plazas totales (incl. conductor)
          <input type="number" id="cr-v-seats" min="1" max="60" value="${veh?.seats_total ?? 5}">
        </label>
        <label>Conductor
          <select id="cr-v-driver">
            <option value="">Sin asignar</option>
            ${ctx.travelers.map(t => `<option value="${esc(t.key)}" ${veh?.driver_key === t.key ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}
          </select>
        </label>
        <label>Salida / Regreso
          <div style="display:flex;gap:6px">
            <input type="text" id="cr-v-dep" maxlength="40" value="${esc(veh?.departure_at || '')}" placeholder="Ida (ej. Vie 17:00)">
            <input type="text" id="cr-v-ret" maxlength="40" value="${esc(veh?.return_at || '')}" placeholder="Vuelta">
          </div>
        </label>
      `;
      body.append(grid);

      const paxBox = div('mt-cr-checklist-box');
      paxBox.innerHTML = '<small>Pasajeros asignados:</small>';
      const paxList = div('mt-cr-checklist-grid');
      for (const t of ctx.travelers) {
        const lbl = document.createElement('label');
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.value = t.key;
        cb.checked = paxSet.has(t.key);
        lbl.append(cb, document.createTextNode(' ' + t.label));
        paxList.append(lbl);
      }
      paxBox.append(paxList);
      body.append(paxBox);

      const notes = div();
      notes.style.marginTop = '8px';
      notes.innerHTML = `<label>Notas del vehículo<input type="text" id="cr-v-notes" maxlength="400" value="${esc(veh?.notes || '')}" placeholder="Maletero, punto de recogida…"></label>`;
      body.append(notes);

      const acts = div('mt-cr-modal-actions');
      const save = document.createElement('button');
      save.type = 'button';
      save.className = 'btn-propose';
      save.textContent = isNew ? 'Crear vehículo' : 'Guardar cambios';
      save.onclick = async () => {
        const name = body.querySelector('#cr-v-name').value.trim();
        if (!name) { showStatus('Indica el nombre del vehículo.', 'err'); return; }
        const driverKey = body.querySelector('#cr-v-driver').value || null;
        const passengerKeys = [...paxList.querySelectorAll('input:checked')].map(c => c.value).filter(k => k !== driverKey);
        save.disabled = true;
        try {
          await crSaveVehicle(veh?.id || null, {
            name,
            seats_total: Number(body.querySelector('#cr-v-seats').value) || 4,
            driver_key: driverKey,
            departure_at: body.querySelector('#cr-v-dep').value.trim(),
            return_at: body.querySelector('#cr-v-ret').value.trim(),
            passenger_keys: passengerKeys,
            notes: body.querySelector('#cr-v-notes').value.trim(),
          });
          close();
          showStatus('Vehículo guardado.', 'ok');
        } catch (e) {
          save.disabled = false;
          showStatus(e.message || String(e), 'err');
        }
      };
      acts.append(save);
      if (!isNew) {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'btn-pc';
        del.textContent = 'Eliminar vehículo';
        del.onclick = async () => {
          del.disabled = true;
          try { await crSaveVehicle(veh.id, null); close(); showStatus('Vehículo eliminado.', 'ok'); }
          catch (e) { del.disabled = false; showStatus(e.message || String(e), 'err'); }
        };
        acts.append(del);
      }
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'btn-pc';
      cancel.textContent = 'Cancelar';
      cancel.onclick = close;
      acts.append(cancel);
      body.append(acts);
    });
  }

  // ── Subvista 1: Resumen ───────────────────────────────────────────────────
  function renderOverviewTab(host, ctx) {
    const { travelers, effective, vehicles, economics, alerts } = ctx;
    const conf = travelers.filter(t => t.profile?.attendance === 'confirmed').length;
    const estAtt = travelers.filter(t => ['likely', 'unsure'].includes(t.profile?.attendance)).length;
    const unkAtt = travelers.filter(t => !t.profile?.attendance || t.profile.attendance === 'unknown').length;
    const delCount = crData.delegated.length;
    const discOpen = effective.discrepancies.filter(d => d.resolution === 'unresolved').length;
    const seatsTotal = vehicles.reduce((s, v) => s + Number(v.seats_total || 0), 0);
    const attendingN = economics.totals.attendingCount;

    const kpis = div('mt-cr-kpis');
    kpis.innerHTML = `
      <div class="mt-cr-kpi">
        <span class="mt-cr-kpi-ic"><i class="fa-solid fa-users" aria-hidden="true"></i></span>
        <div><small>Asistencia (${travelers.length} viajeros)</small><strong>${conf} conf · ${estAtt} prob/dud · ${unkAtt} s/c</strong></div>
      </div>
      <div class="mt-cr-kpi">
        <span class="mt-cr-kpi-ic"><i class="fa-solid fa-table-cells" aria-hidden="true"></i></span>
        <div><small>Respuestas y trazabilidad</small><strong>${respuestas.length} directas · ${delCount} delegadas</strong>${discOpen ? `<em>${discOpen} discrepancia(s)</em>` : ''}</div>
      </div>
      <div class="mt-cr-kpi">
        <span class="mt-cr-kpi-ic"><i class="fa-solid fa-car-side" aria-hidden="true"></i></span>
        <div><small>Plazas en vehículos</small><strong>${seatsTotal} plazas / ${attendingN} viaj.</strong><span>${vehicles.length} vehículo(s) registrados</span></div>
      </div>
      <div class="mt-cr-kpi">
        <span class="mt-cr-kpi-ic"><i class="fa-solid fa-wallet" aria-hidden="true"></i></span>
        <div><small>Control económico privado</small><strong>${euro(economics.totals.totalCollected)} cobrado</strong><span>Previsto ${euro(economics.totals.totalEstimated)} · Pend. ${euro(economics.totals.pendingToCollect)}</span></div>
      </div>
    `;
    host.append(kpis);

    const card = div('card');
    card.innerHTML = `<div class="card-title"><span class="num"><i class="fa-solid fa-bell" aria-hidden="true"></i></span> Alertas y tareas pendientes (${alerts.length})</div>`;
    if (!alerts.length) {
      card.append(div('mt-work-note', 'Todo en orden: sin discrepancias pendientes, sobrecupos ni descuadres críticos.'));
    } else {
      const list = div('mt-cr-alerts-list');
      for (const a of alerts) {
        const row = div(`mt-cr-alert is-${a.severity}`);
        const glyph = a.severity === 'err' ? 'fa-circle-xmark' : a.severity === 'warn' ? 'fa-triangle-exclamation' : 'fa-circle-info';
        row.innerHTML = `<i class="fa-solid ${glyph}" aria-hidden="true"></i><div><strong>${esc(a.title)}</strong><small>${esc(a.detail)}</small></div>`;
        const go = document.createElement('button');
        go.type = 'button';
        go.className = 'btn-pc';
        go.textContent = a.kind === 'discrepancy' ? 'Resolver' : 'Ir';
        go.onclick = () => {
          if (a.kind === 'discrepancy' && a.travelerKey && a.qid) {
            const tr = travelers.find(t => t.key === a.travelerKey);
            const q = schema.find(x => x.id === a.qid);
            if (tr && q) { openDelegatedEditor(tr, q); return; }
          }
          crState.tab = a.targetTab || 'matrix';
          renderControlRoom();
        };
        row.append(go);
        list.append(row);
      }
      card.append(list);
    }
    host.append(card);
  }

  // ── Subvista 2: Viajeros y Matriz editable ────────────────────────────────
  function renderMatrixTab(host, ctx) {
    const { travelers, effective, economics } = ctx;
    const qs = schema.filter(q => !q.config?.esEncabezado && q.tipo !== 'textarea');
    const ecoByKey = new Map(economics.byTraveler.map(r => [r.travelerKey, r]));
    const discKeys = new Set(effective.discrepancies.filter(d => d.resolution === 'unresolved').map(d => `${d.travelerKey}||${d.qid}`));

    // Barra superior: añadir viajero sin cuenta + búsqueda + filtros
    const toolbar = div('card mt-cr-toolbar-card');
    const addBar = div('mt-cr-inline-row');
    const inpName = document.createElement('input');
    inpName.type = 'text'; inpName.maxLength = 80; inpName.placeholder = 'Añadir viajero sin cuenta (nombre o alias)…';
    const selAtt = document.createElement('select');
    Object.entries(ATT_LABELS).forEach(([k, l]) => selAtt.append(new Option(l, k)));
    selAtt.value = 'confirmed';
    const btnAdd = document.createElement('button');
    btnAdd.type = 'button'; btnAdd.className = 'btn-propose';
    btnAdd.innerHTML = '<i class="fa-solid fa-user-plus" aria-hidden="true"></i> Añadir viajero';
    btnAdd.onclick = async () => {
      const name = inpName.value.trim();
      if (!name) { showStatus('Escribe el nombre del viajero.', 'err'); return; }
      btnAdd.disabled = true;
      try {
        const cData = typeof censusCurrent === 'function' ? censusCurrent() : { revision: 0 };
        await apiAuth({ action: 'edit_census', ...user, operation: 'add', data: { label: name }, revision: cData?.revision ?? 0 });
        if (typeof refreshCensus === 'function') await refreshCensus(true);
        const updatedDir = typeof censusDirectory === 'function' ? censusDirectory() : [];
        const created = updatedDir.find(p => p.label.toLowerCase() === name.toLowerCase());
        if (created) {
          await crSaveProfile(created.key, { attendance: selAtt.value, attendance_source: 'confirmed' });
        }
        inpName.value = '';
        await refreshControlRoom(true);
        showStatus(`${name} añadido al censo del viaje.`, 'ok');
      } catch (e) {
        showStatus(e.message || String(e), 'err');
      } finally {
        btnAdd.disabled = false;
      }
    };
    addBar.append(inpName, selAtt, btnAdd);

    const filterRow = div('mt-cr-filter-row');
    const search = document.createElement('input');
    search.id = 'cr-search-input'; search.type = 'search'; search.placeholder = 'Buscar viajero…'; search.value = crState.search;
    search.dataset.crAllowRerender = '1';
    search.oninput = () => { crState.search = search.value; renderControlRoom(); };
    filterRow.append(search);

    for (const [fk, fl] of [['all', 'Todos'], ['no_account', 'Sin cuenta'], ['discrepancy', 'Discrepancias'], ['unpaid', 'Pend. pago'], ['no_answer', 'Sin respuesta']]) {
      const fb = document.createElement('button');
      fb.type = 'button';
      fb.className = 'mt-cr-filter-pill' + (crState.filter === fk ? ' active' : '');
      fb.textContent = fl;
      fb.onclick = () => { crState.filter = fk; renderControlRoom(); };
      filterRow.append(fb);
    }
    toolbar.append(addBar, filterRow);
    host.append(toolbar);

    // Filtrado
    const filtered = travelers.filter(t => {
      if (crState.search && !t.label.toLowerCase().includes(crState.search.toLowerCase())) return false;
      const eco = ecoByKey.get(t.key);
      if (crState.filter === 'no_account') return !t.hasAccount;
      if (crState.filter === 'discrepancy') return effective.discrepancies.some(d => d.travelerKey === t.key && d.resolution === 'unresolved');
      if (crState.filter === 'unpaid') return (eco?.pendingEstimated || 0) > 0.01;
      if (crState.filter === 'no_answer') return !t.hasDirectResponse && !crData.delegated.some(d => d.traveler_key === t.key);
      return true;
    });

    // Operaciones masivas sobre viajeros marcados
    if (crState.selectedKeys.size > 0) {
      const bulk = div('mt-cr-bulk-bar');
      bulk.innerHTML = `<span><b>${crState.selectedKeys.size}</b> seleccionado(s)</span>`;
      const bulkAtt = document.createElement('select');
      bulkAtt.append(new Option('Cambiar asistencia a…', ''));
      Object.entries(ATT_LABELS).forEach(([k, l]) => bulkAtt.append(new Option(l, k)));
      bulkAtt.onchange = async () => {
        if (!bulkAtt.value) return;
        const val = bulkAtt.value;
        bulkAtt.disabled = true;
        try {
          for (const k of crState.selectedKeys) {
            const cur = travelers.find(x => x.key === k)?.profile || {};
            await crSaveProfile(k, { ...cur, attendance: val, attendance_source: 'confirmed' });
          }
          crState.selectedKeys.clear();
          showStatus('Asistencia actualizada en bloque.', 'ok');
        } catch (e) { showStatus(e.message || String(e), 'err'); }
      };
      const bulkCost = document.createElement('button');
      bulkCost.type = 'button'; bulkCost.className = 'btn-pc';
      bulkCost.textContent = '+ Repartir gasto entre seleccionados';
      bulkCost.onclick = () => {
        crState.tab = 'economics';
        crState._prefillSplitKeys = [...crState.selectedKeys];
        renderControlRoom();
      };
      const clearSel = document.createElement('button');
      clearSel.type = 'button'; clearSel.className = 'btn-pc'; clearSel.textContent = 'Limpiar selección';
      clearSel.onclick = () => { crState.selectedKeys.clear(); renderControlRoom(); };
      bulk.append(bulkAtt, bulkCost, clearSel);
      host.append(bulk);
    }

    // Tabla matriz editable
    const wrap = div('card mt-cr-table-card');
    const scroll = div('mt-cr-table-scroll');
    const table = document.createElement('table');
    table.className = 'mt-cr-matrix';
    const thead = document.createElement('thead');
    const hRow = document.createElement('tr');
    const thAll = document.createElement('th');
    const cbAll = document.createElement('input');
    cbAll.type = 'checkbox'; cbAll.setAttribute('aria-label', 'Seleccionar todos');
    cbAll.checked = filtered.length > 0 && filtered.every(t => crState.selectedKeys.has(t.key));
    cbAll.onchange = () => {
      if (cbAll.checked) filtered.forEach(t => crState.selectedKeys.add(t.key));
      else filtered.forEach(t => crState.selectedKeys.delete(t.key));
      renderControlRoom();
    };
    thAll.append(cbAll);
    hRow.append(thAll);

    for (const label of ['Viajero', 'Asistencia', 'Pago']) {
      const th = document.createElement('th');
      th.textContent = label;
      hRow.append(th);
    }
    for (const q of qs) {
      const th = document.createElement('th');
      th.title = q.label;
      th.textContent = q.label.length > 26 ? q.label.slice(0, 25) + '…' : q.label;
      hRow.append(th);
    }
    thead.append(hRow);
    table.append(thead);

    const tbody = document.createElement('tbody');
    if (!filtered.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 4 + qs.length;
      td.className = 'mt-work-note';
      td.textContent = 'No hay viajeros que coincidan con el filtro actual.';
      tr.append(td);
      tbody.append(tr);
    }
    for (const t of filtered) {
      const tr = document.createElement('tr');
      const tdCb = document.createElement('td');
      const cb = document.createElement('input');
      cb.type = 'checkbox'; cb.checked = crState.selectedKeys.has(t.key);
      cb.onchange = () => {
        if (cb.checked) crState.selectedKeys.add(t.key); else crState.selectedKeys.delete(t.key);
        renderControlRoom();
      };
      tdCb.append(cb);
      tr.append(tdCb);

      // Celda viajero
      const tdName = document.createElement('td');
      tdName.className = 'mt-cr-sticky-col';
      const nameBtn = document.createElement('button');
      nameBtn.type = 'button'; nameBtn.className = 'mt-cr-person-btn';
      nameBtn.innerHTML = `<strong>${esc(t.label)}</strong><small>${t.hasAccount ? 'Cuenta vinculada' : 'Sin cuenta'}</small>`;
      nameBtn.onclick = () => openTravelerDrawer(t, ctx);
      tdName.append(nameBtn);
      tr.append(tdName);

      // Celda asistencia editable inline
      const tdAtt = document.createElement('td');
      const attSel = document.createElement('select');
      attSel.className = 'mt-cr-cell-select att-' + (t.profile?.attendance || 'unknown');
      Object.entries(ATT_LABELS).forEach(([k, l]) => attSel.append(new Option(l, k)));
      attSel.value = t.profile?.attendance || 'unknown';
      attSel.onchange = async () => {
        attSel.disabled = true;
        try {
          await crSaveProfile(t.key, { ...t.profile, attendance: attSel.value, attendance_source: 'confirmed' });
        } catch (e) { showStatus(e.message || String(e), 'err'); attSel.disabled = false; }
      };
      tdAtt.append(attSel);
      tr.append(tdAtt);

      // Celda pago
      const tdPay = document.createElement('td');
      const eco = ecoByKey.get(t.key);
      const payBtn = document.createElement('button');
      payBtn.type = 'button';
      payBtn.className = 'mt-cr-pay-pill' + ((eco?.pendingEstimated || 0) <= 0.01 && (eco?.estimatedShare || 0) > 0 ? ' is-paid' : (eco?.paidNet || 0) > 0 ? ' is-partial' : '');
      payBtn.textContent = `${euro(eco?.paidNet || 0)} / ${euro(eco?.estimatedShare || 0)}`;
      payBtn.title = 'Registrar pago';
      payBtn.onclick = () => openQuickPaymentModal(t, eco?.pendingEstimated > 0 ? eco.pendingEstimated : 0);
      tdPay.append(payBtn);
      tr.append(tdPay);

      // Celdas por pregunta
      for (const q of qs) {
        const td = document.createElement('td');
        const directVal = t.directRow ? Esquema.extractAnswer(t.directRow.answers, q) : null;
        const delRec = crData.delegated.find(d => (d.traveler_key === t.key || (t.account && d.traveler_key === t.account)) && d.qid === q.id);
        const hasDirect = !root.ControlRoomModel.isEmptyAnswer(q, directVal);
        const hasConflict = discKeys.has(`${t.key}||${q.id}`);

        let displayVal = directVal;
        let prov = hasDirect ? 'dir' : 'none';
        if (delRec && (!hasDirect || delRec.resolution === 'prefer_delegated')) {
          displayVal = delRec.value;
          prov = delRec.source === 'estimated' ? 'est' : 'com';
        }
        if (hasConflict) prov = 'conflict';

        const cellBtn = document.createElement('button');
        cellBtn.type = 'button';
        cellBtn.className = `mt-cr-q-cell prov-${prov}`;
        const provLabel = prov === 'conflict' ? '⚠ Discrep.' : prov === 'dir' ? 'Dir' : prov === 'com' ? 'Com' : prov === 'est' ? 'Est' : '+';
        cellBtn.innerHTML = `<span class="mt-cr-cell-txt">${esc(formatAnswerBrief(q, displayVal))}</span><span class="mt-cr-prov ${prov}">${provLabel}</span>`;
        cellBtn.onclick = () => openDelegatedEditor(t, q);
        td.append(cellBtn);
        tr.append(td);
      }

      tbody.append(tr);
    }
    table.append(tbody);
    scroll.append(table);
    wrap.append(scroll);
    host.append(wrap);
  }

  // ── Subvista 3: Logística y Vehículos ─────────────────────────────────────
  function renderLogisticsTab(host, ctx) {
    const { travelers } = ctx;
    const vehicles = crData.vehicles || [];

    // Tarjeta vehículos
    const vCard = div('card');
    const vHead = div('mt-cr-section-head');
    vHead.innerHTML = `<div class="card-title"><span class="num"><i class="fa-solid fa-car-side" aria-hidden="true"></i></span> Vehículos y reparto de viajeros (${vehicles.length})</div>`;
    const vBtns = div('mt-cr-inline-row');
    const btnAddV = document.createElement('button');
    btnAddV.type = 'button'; btnAddV.className = 'btn-propose';
    btnAddV.innerHTML = '<i class="fa-solid fa-plus" aria-hidden="true"></i> Añadir vehículo';
    btnAddV.onclick = () => openVehicleModal(null, ctx);
    const btnMap = document.createElement('button');
    btnMap.type = 'button'; btnMap.className = 'btn-pc';
    btnMap.innerHTML = '<i class="fa-solid fa-map-location-dot" aria-hidden="true"></i> Ver Mapa';
    btnMap.onclick = () => { if (typeof openMapModal === 'function') openMapModal(); };
    vBtns.append(btnAddV, btnMap);
    vHead.append(vBtns);
    vCard.append(vHead);

    if (!vehicles.length) {
      vCard.append(div('mt-work-note', 'Todavía no hay vehículos definidos aquí. Añade uno para organizar plazas, salidas y gastos de gasolina.'));
    } else {
      const vGrid = div('mt-cr-vehicles-grid');
      for (const v of vehicles) {
        const driver = travelers.find(t => t.key === v.driver_key);
        const pax = (v.passenger_keys || []).map(k => travelers.find(t => t.key === k)).filter(Boolean);
        const occ = (driver ? 1 : 0) + pax.length;
        const cap = Number(v.seats_total || 4);
        const over = occ > cap;

        const vc = div('mt-cr-vehicle-card' + (over ? ' is-over' : ''));
        vc.innerHTML = `
          <div class="mt-cr-vehicle-head">
            <strong><i class="fa-solid fa-car" aria-hidden="true"></i> ${esc(v.name)}</strong>
            <span class="mt-cr-seats-pill ${over ? 'over' : ''}">${occ}/${cap} plazas</span>
          </div>
          <div class="mt-cr-vehicle-meta">
            <span><b>Conductor:</b> ${driver ? esc(driver.label) : 'Sin asignar'}</span>
            ${v.departure_at || v.return_at ? `<span><b>Horario:</b> ${esc(v.departure_at || '—')} → ${esc(v.return_at || '—')}</span>` : ''}
            <span><b>Pasajeros (${pax.length}):</b> ${pax.length ? pax.map(p => esc(p.label)).join(', ') : 'Ninguno asignado'}</span>
            ${v.notes ? `<small>${esc(v.notes)}</small>` : ''}
          </div>
        `;
        const ed = document.createElement('button');
        ed.type = 'button'; ed.className = 'btn-pc';
        ed.innerHTML = '<i class="fa-solid fa-pen" aria-hidden="true"></i> Editar coche y pasajeros';
        ed.onclick = () => openVehicleModal(v, ctx);
        vc.append(ed);
        vGrid.append(vc);
      }
      vCard.append(vGrid);
    }
    host.append(vCard);

    // Tabla rápida de horarios y orígenes de viajeros
    const tCard = div('card');
    tCard.innerHTML = `<div class="card-title"><span class="num"><i class="fa-solid fa-clock" aria-hidden="true"></i></span> Horarios, orígenes y transporte por viajero</div>`;
    const scroll = div('mt-cr-table-scroll');
    const table = document.createElement('table');
    table.className = 'mt-cr-matrix';
    table.innerHTML = '<thead><tr><th>Viajero</th><th>Asistencia</th><th>Salida / Llegada ida</th><th>Salida vuelta</th><th>Origen</th><th>Transporte</th><th>Plazas</th><th>Notas logísticas</th></tr></thead>';
    const tbody = document.createElement('tbody');

    for (const t of travelers) {
      const tr = document.createElement('tr');
      const p = t.profile || {};
      const mkInput = (field, val, placeholder, type = 'text') => {
        const inp = document.createElement('input');
        inp.type = type; inp.className = 'mt-cr-cell-input'; inp.value = val ?? ''; inp.placeholder = placeholder;
        inp.onchange = async () => {
          try {
            await crSaveProfile(t.key, { ...p, [field]: type === 'number' ? inp.value : inp.value.trim() });
          } catch (e) { showStatus(e.message || String(e), 'err'); }
        };
        return inp;
      };
      const tdN = document.createElement('td');
      tdN.innerHTML = `<strong>${esc(t.label)}</strong>`;
      const tdA = document.createElement('td');
      tdA.textContent = ATT_LABELS[p.attendance || 'unknown'];
      const tdArr = document.createElement('td'); tdArr.append(mkInput('arrival_at', p.arrival_at, 'Vie 18:00'));
      const tdDep = document.createElement('td'); tdDep.append(mkInput('departure_at', p.departure_at, 'Dom 17:00'));
      const tdOrig = document.createElement('td'); tdOrig.append(mkInput('origin_text', p.origin_text, 'Ciudad origen'));

      const tdRole = document.createElement('td');
      const roleSel = document.createElement('select');
      roleSel.className = 'mt-cr-cell-select';
      [['', '—'], ['driver', 'Conductor'], ['passenger', 'Pasajero'], ['independent', 'Por su cuenta']].forEach(([k, l]) => roleSel.append(new Option(l, k)));
      roleSel.value = p.transport_role || '';
      roleSel.onchange = () => crSaveProfile(t.key, { ...p, transport_role: roleSel.value }).catch(e => showStatus(e.message, 'err'));
      tdRole.append(roleSel);

      const tdSeats = document.createElement('td');
      const seatsInp = mkInput('transport_seats', p.transport_seats, '—', 'number');
      seatsInp.min = '0'; seatsInp.max = '60'; seatsInp.style.width = '64px';
      tdSeats.append(seatsInp);

      const tdNotes = document.createElement('td'); tdNotes.append(mkInput('transport_notes', p.transport_notes, 'Dependencias / notas'));
      tr.append(tdN, tdA, tdArr, tdDep, tdOrig, tdRole, tdSeats, tdNotes);
      tbody.append(tr);
    }
    table.append(tbody);
    scroll.append(table);
    tCard.append(scroll);
    host.append(tCard);
  }

  // ── Subvista 4: Economía y Cuentas (privada del organizador) ──────────────
  function renderEconomicsTab(host, ctx) {
    const { travelers, economics } = ctx;
    const { totals, byTraveler, costItems } = economics;
    const vehicles = crData.vehicles || [];
    const prefillTargets = crState._prefillSplitKeys || null;
    if (prefillTargets) delete crState._prefillSplitKeys;

    // 1. Resumen de tesorería
    const kpiCard = div('card');
    kpiCard.innerHTML = `
      <div class="card-title"><span class="num"><i class="fa-solid fa-vault" aria-hidden="true"></i></span> Tesorería y cuentas del viaje (privado del organizador)</div>
      <div class="mt-cr-eco-kpis">
        <div><small>Total previsto</small><strong>${euro(totals.totalEstimated)}</strong><span>${euro(totals.perPersonAttending)}/pers (${totals.attendingCount} asist.)</span></div>
        <div><small>Comprometido / reservado</small><strong>${euro(totals.totalCommitted)}</strong><span>Si solo confirmados (${totals.confirmedCount}): ${euro(totals.perPersonConfirmedOnly)}/pers</span></div>
        <div><small>Adelantado por ti</small><strong>${euro(totals.organizerAdvanced)}</strong><span>Pend. pagar proveedores: ${euro(totals.pendingToPayProviders)}</span></div>
        <div><small>Cobrado de viajeros</small><strong>${euro(totals.totalCollected)}</strong><span>Pendiente de cobrar: ${euro(totals.pendingToCollect)}</span></div>
        <div class="${totals.organizerNetBalance < 0 ? 'is-neg' : 'is-pos'}"><small>Tu saldo neto</small><strong>${euro(totals.organizerNetBalance)}</strong><span>${totals.organizerNetBalance < 0 ? 'Tienes adelantado este importe' : 'Saldo a favor en caja'}</span></div>
      </div>
    `;
    host.append(kpiCard);

    // 2. Quién ha pagado y cuánto
    const paxCard = div('card');
    paxCard.innerHTML = '<div class="card-title"><span class="num"><i class="fa-solid fa-money-check-dollar" aria-hidden="true"></i></span> Quién ha pagado y cuánto</div>';
    const pScroll = div('mt-cr-table-scroll');
    const pTable = document.createElement('table');
    pTable.className = 'mt-cr-matrix';
    pTable.innerHTML = '<thead><tr><th>Viajero</th><th>Asistencia</th><th>Previsto</th><th>Comprometido</th><th>Solo conf.</th><th>Pagado neto</th><th>Pendiente</th><th>Tope</th><th>Acciones</th></tr></thead>';
    const pBody = document.createElement('tbody');

    for (const row of byTraveler) {
      const tr = document.createElement('tr');
      const tObj = travelers.find(x => x.key === row.travelerKey);
      const pendingCls = row.pendingEstimated > 0.01 ? 'is-pending' : row.pendingEstimated < -0.01 ? 'is-overpaid' : 'is-settled';
      tr.innerHTML = `
        <td><strong>${esc(row.label)}</strong></td>
        <td>${esc(ATT_LABELS[row.attendance] || row.attendance)}</td>
        <td>${euro(row.estimatedShare)}</td>
        <td>${euro(row.committedShare)}</td>
        <td>${row.attendance === 'confirmed' ? euro(row.confirmedOnlyShare) : '—'}</td>
        <td><strong>${euro(row.paidNet)}</strong></td>
        <td class="${pendingCls}"><strong>${euro(row.pendingEstimated)}</strong></td>
        <td class="${row.overBudgetEstimated ? 'is-overbudget' : ''}">${row.budgetCap != null ? euro(row.budgetCap) + (row.overBudgetEstimated ? ' ⚠' : '') : '—'}</td>
      `;
      const tdAct = document.createElement('td');
      tdAct.className = 'mt-cr-cell-actions';
      const btnPay = document.createElement('button');
      btnPay.type = 'button'; btnPay.className = 'btn-pc'; btnPay.textContent = '+ Pago';
      btnPay.onclick = () => tObj && openQuickPaymentModal(tObj, row.pendingEstimated > 0 ? row.pendingEstimated : 0, 'payment_received');
      const btnRef = document.createElement('button');
      btnRef.type = 'button'; btnRef.className = 'btn-pc'; btnRef.textContent = 'Devolución';
      btnRef.onclick = () => tObj && openQuickPaymentModal(tObj, 0, 'refund');
      tdAct.append(btnPay, btnRef);
      tr.append(tdAct);
      pBody.append(tr);
    }
    pTable.append(pBody);
    pScroll.append(pTable);
    paxCard.append(pScroll);
    host.append(paxCard);

    // 3. Cuentas futuras y partidas de coste (alojamiento, gasolina, comidas, actividades…)
    const costCard = div('card');
    costCard.innerHTML = '<div class="card-title"><span class="num"><i class="fa-solid fa-receipt" aria-hidden="true"></i></span> Cuentas futuras, reservas y gastos (alojamiento, gasolina, comidas…)</div>';

    const form = div('mt-cr-cost-form');
    const presets = div('mt-cr-presets');
    for (const [ck, cl] of Object.entries(CAT_LABELS)) {
      const pb = document.createElement('button');
      pb.type = 'button'; pb.className = 'mt-cr-filter-pill'; pb.textContent = cl;
      pb.onclick = () => {
        form.querySelector('#cr-c-cat').value = ck;
        if (!form.querySelector('#cr-c-title').value.trim()) form.querySelector('#cr-c-title').value = cl;
        if (ck === 'gasolina' && vehicles.length) {
          form.querySelector('#cr-c-split').value = 'vehicle';
          syncExtraSelectors();
        }
      };
      presets.append(pb);
    }
    form.append(presets);

    const grid = div('mt-cr-form-grid');
    grid.innerHTML = `
      <label>Categoría
        <select id="cr-c-cat">
          ${Object.entries(CAT_LABELS).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}
        </select>
      </label>
      <label>Concepto
        <input type="text" id="cr-c-title" maxlength="160" placeholder="Ej. Gasolina coche Ana / Compra supermercado">
      </label>
      <label>Importe (€)
        <input type="number" id="cr-c-amt" min="0" step="0.01" placeholder="0.00">
      </label>
      <label>Estado del gasto
        <select id="cr-c-status">
          <option value="estimated">Previsto (cuenta futura)</option>
          <option value="committed">Comprometido / reservado</option>
          <option value="paid">Ya pagado</option>
        </select>
      </label>
      <label>Cómo se reparte
        <select id="cr-c-split">
          ${Object.entries(SPLIT_LABELS).map(([k, l]) => `<option value="${k}" ${prefillTargets && k === 'shared_selected' ? 'selected' : ''}>${l}</option>`).join('')}
        </select>
      </label>
      <label>Quién lo paga / adelanta
        <select id="cr-c-paidby">
          <option value="pending">Pendiente de pagar</option>
          <option value="organizer">Adelantado por ti (organizador)</option>
          <option value="direct">Cada viajero directamente</option>
        </select>
      </label>
    `;
    form.append(grid);

    const extraSlot = div('mt-cr-extra-slot');
    const previewNote = div('mt-work-note');
    form.append(extraSlot, previewNote);

    const syncExtraSelectors = () => {
      extraSlot.replaceChildren();
      const sp = form.querySelector('#cr-c-split').value;
      if (sp === 'vehicle') {
        const lab = document.createElement('label');
        lab.textContent = 'Vehículo asociado: ';
        const sel = document.createElement('select');
        sel.id = 'cr-c-vehicle';
        vehicles.forEach(v => sel.append(new Option(v.name, v.id)));
        if (!vehicles.length) sel.append(new Option('(Crea un vehículo en Logística primero)', ''));
        lab.append(sel);
        extraSlot.append(lab);
      } else if (sp === 'single_traveler') {
        const lab = document.createElement('label');
        lab.textContent = 'Viajero: ';
        const sel = document.createElement('select');
        sel.id = 'cr-c-traveler';
        travelers.forEach(t => sel.append(new Option(t.label, t.key)));
        lab.append(sel);
        extraSlot.append(lab);
      } else if (sp === 'shared_selected' || sp === 'per_person_selected') {
        const box = div('mt-cr-checklist-grid');
        for (const t of travelers) {
          const l = document.createElement('label');
          const c = document.createElement('input');
          c.type = 'checkbox'; c.value = t.key;
          c.checked = prefillTargets ? prefillTargets.includes(t.key) : (t.profile?.attendance !== 'declined');
          l.append(c, document.createTextNode(' ' + t.label));
          box.append(l);
        }
        extraSlot.append(box);
      }
      updateCostPreview();
    };

    const updateCostPreview = () => {
      const amt = Number(form.querySelector('#cr-c-amt').value) || 0;
      const sp = form.querySelector('#cr-c-split').value;
      let n = 0;
      if (sp === 'shared_attending' || sp === 'per_person_attending') n = totals.attendingCount;
      else if (sp === 'shared_selected' || sp === 'per_person_selected') n = extraSlot.querySelectorAll('input:checked').length;
      else if (sp === 'vehicle') {
        const vid = extraSlot.querySelector('#cr-c-vehicle')?.value;
        const v = vehicles.find(x => String(x.id) === String(vid));
        n = v ? root.ControlRoomModel.vehicleMembers(v).length : 0;
      } else if (sp === 'single_traveler') n = 1;
      const pp = sp.startsWith('per_person') ? amt : (n > 0 ? amt / n : 0);
      previewNote.textContent = n > 0
        ? `Reparto estimado: ${euro(pp)} por persona (${n} participante(s)).`
        : sp === 'none' ? 'Apunte global del viaje (no suma a cuotas individuales).' : 'Selecciona al menos 1 persona o vehículo.';
    };

    form.querySelector('#cr-c-split').onchange = syncExtraSelectors;
    form.querySelector('#cr-c-amt').oninput = updateCostPreview;
    syncExtraSelectors();

    const addCostBtn = document.createElement('button');
    addCostBtn.type = 'button'; addCostBtn.className = 'btn-propose';
    addCostBtn.style.marginTop = '8px';
    addCostBtn.innerHTML = '<i class="fa-solid fa-plus" aria-hidden="true"></i> Añadir partida / cuenta futura';
    addCostBtn.onclick = async () => {
      const title = form.querySelector('#cr-c-title').value.trim();
      const amount = Number(form.querySelector('#cr-c-amt').value);
      if (!title || !Number.isFinite(amount) || amount < 0) { showStatus('Indica concepto e importe válido.', 'err'); return; }
      const sp = form.querySelector('#cr-c-split').value;
      const target_keys = (sp === 'shared_selected' || sp === 'per_person_selected')
        ? [...extraSlot.querySelectorAll('input:checked')].map(c => c.value) : [];
      const vehicle_id = sp === 'vehicle' ? (extraSlot.querySelector('#cr-c-vehicle')?.value || null) : null;
      const traveler_key = sp === 'single_traveler' ? (extraSlot.querySelector('#cr-c-traveler')?.value || null) : null;
      addCostBtn.disabled = true;
      try {
        await crSaveLedger(null, {
          entry_type: 'cost_item',
          category: form.querySelector('#cr-c-cat').value,
          title,
          amount,
          status: form.querySelector('#cr-c-status').value,
          split_mode: sp,
          target_keys,
          vehicle_id,
          traveler_key,
          paid_by: form.querySelector('#cr-c-paidby').value,
          occurred_on: hoyLocal(),
        });
        showStatus('Partida económica añadida.', 'ok');
      } catch (e) {
        addCostBtn.disabled = false;
        showStatus(e.message || String(e), 'err');
      }
    };
    form.append(addCostBtn);
    costCard.append(form);

    // Listado de partidas actuales
    if (costItems.length) {
      const cScroll = div('mt-cr-table-scroll');
      const cTable = document.createElement('table');
      cTable.className = 'mt-cr-matrix';
      cTable.innerHTML = '<thead><tr><th>Concepto</th><th>Categoría</th><th>Total</th><th>Por pers.</th><th>Estado</th><th>Pagado por</th><th>Acción</th></tr></thead>';
      const cBody = document.createElement('tbody');
      for (const it of costItems) {
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td><strong>${esc(it.title)}</strong><small>${esc(SPLIT_LABELS[it.split_mode] || it.split_mode)} (${it.participantsCount})</small></td>
          <td>${esc(CAT_LABELS[it.category] || it.category)}</td>
          <td><strong>${euro(it.amount)}</strong></td>
          <td>${it.participantsCount ? euro(it.perPersonAmount) : '—'}</td>
        `;
        const tdSt = document.createElement('td');
        const stSel = document.createElement('select');
        stSel.className = 'mt-cr-cell-select';
        [['estimated', 'Previsto'], ['committed', 'Comprometido'], ['paid', 'Pagado']].forEach(([k, l]) => stSel.append(new Option(l, k)));
        stSel.value = it.status;
        stSel.onchange = () => crSaveLedger(it.id, { ...it, status: stSel.value }).catch(e => showStatus(e.message, 'err'));
        tdSt.append(stSel);

        const tdPb = document.createElement('td');
        const pbSel = document.createElement('select');
        pbSel.className = 'mt-cr-cell-select';
        [['pending', 'Pendiente'], ['organizer', 'Adelantado por ti'], ['direct', 'Directo viajeros']].forEach(([k, l]) => pbSel.append(new Option(l, k)));
        pbSel.value = it.paid_by || 'pending';
        pbSel.onchange = () => crSaveLedger(it.id, { ...it, paid_by: pbSel.value }).catch(e => showStatus(e.message, 'err'));
        tdPb.append(pbSel);

        const tdAct = document.createElement('td');
        const vBtn = document.createElement('button');
        vBtn.type = 'button'; vBtn.className = 'btn-pc'; vBtn.textContent = 'Anular';
        vBtn.onclick = () => crSaveLedger(it.id, { void: true }).catch(e => showStatus(e.message, 'err'));
        tdAct.append(vBtn);
        tr.append(tdSt, tdPb, tdAct);
        cBody.append(tr);
      }
      cTable.append(cBody);
      cScroll.append(cTable);
      costCard.append(cScroll);
    }
    host.append(costCard);

    // 4. Historial de movimientos
    const histCard = div('card');
    histCard.innerHTML = '<div class="card-title"><span class="num"><i class="fa-solid fa-clock-rotate-left" aria-hidden="true"></i></span> Historial de movimientos económicos</div>';
    const hFilters = div('mt-cr-filter-row');
    const selT = document.createElement('select');
    selT.append(new Option('Todos los viajeros', ''));
    travelers.forEach(t => selT.append(new Option(t.label, t.key)));
    selT.value = crState.ledgerFilterTraveler;
    selT.onchange = () => { crState.ledgerFilterTraveler = selT.value; renderControlRoom(); };

    const selK = document.createElement('select');
    [['', 'Todos los tipos'], ['payment_received', 'Pagos recibidos'], ['refund', 'Devoluciones'], ['cost_item', 'Gastos / reservas'], ['organizer_advance', 'Adelantos organizador']].forEach(([k, l]) => selK.append(new Option(l, k)));
    selK.value = crState.ledgerFilterType;
    selK.onchange = () => { crState.ledgerFilterType = selK.value; renderControlRoom(); };

    const chkVoid = document.createElement('label');
    const cbVoid = document.createElement('input');
    cbVoid.type = 'checkbox'; cbVoid.checked = crState.showVoided;
    cbVoid.onchange = () => { crState.showVoided = cbVoid.checked; renderControlRoom(); };
    chkVoid.append(cbVoid, document.createTextNode(' Mostrar anulados'));
    hFilters.append(selT, selK, chkVoid);
    histCard.append(hFilters);

    const rows = (crData.ledger || []).filter(e => {
      if (!crState.showVoided && (e.status === 'voided' || e.voided_at)) return false;
      if (crState.ledgerFilterTraveler && e.traveler_key !== crState.ledgerFilterTraveler) return false;
      if (crState.ledgerFilterType && e.entry_type !== crState.ledgerFilterType) return false;
      return true;
    });
    if (!rows.length) {
      histCard.append(div('mt-work-note', 'No hay movimientos registrados con estos filtros.'));
    } else {
      const hScroll = div('mt-cr-table-scroll');
      const hTable = document.createElement('table');
      hTable.className = 'mt-cr-matrix';
      hTable.innerHTML = '<thead><tr><th>Fecha</th><th>Tipo</th><th>Viajero</th><th>Concepto</th><th>Importe</th><th>Método</th><th>Autor</th><th>Acción</th></tr></thead>';
      const hBody = document.createElement('tbody');
      const kindNames = { cost_item: 'Gasto', payment_received: 'Pago', refund: 'Devolución', organizer_advance: 'Adelanto', commitment_override: 'Ajuste' };
      for (const e of rows) {
        const voided = e.status === 'voided' || !!e.voided_at;
        const tLabel = e.traveler_key ? (travelers.find(t => t.key === e.traveler_key)?.label || e.traveler_key) : 'Grupo';
        const tr = document.createElement('tr');
        if (voided) tr.className = 'is-voided';
        tr.innerHTML = `
          <td>${esc(e.occurred_on || (e.created_at ? String(e.created_at).slice(0, 10) : '—'))}</td>
          <td>${esc(kindNames[e.entry_type] || e.entry_type)}</td>
          <td>${esc(tLabel)}</td>
          <td>${esc(e.title)}${e.notes ? `<small>${esc(e.notes)}</small>` : ''}</td>
          <td><strong>${e.entry_type === 'refund' ? '−' : ''}${euro(e.amount)}</strong></td>
          <td>${esc(e.method || '—')}</td>
          <td>${esc(e.author || '—')}</td>
        `;
        const tdA = document.createElement('td');
        if (!voided) {
          const vb = document.createElement('button');
          vb.type = 'button'; vb.className = 'btn-pc'; vb.textContent = 'Anular';
          vb.onclick = () => crSaveLedger(e.id, { void: true }).catch(err => showStatus(err.message, 'err'));
          tdA.append(vb);
        } else {
          tdA.textContent = 'Anulado';
        }
        tr.append(tdA);
        hBody.append(tr);
      }
      hTable.append(hBody);
      hScroll.append(hTable);
      histCard.append(hScroll);
    }
    host.append(histCard);
  }

  // ── Subvista 5: Decisiones y Simulador de escenarios ──────────────────────
  function renderPlannerTab(host, ctx) {
    const { travelers, censusDir } = ctx;

    // 1. Decisiones oficiales
    const decCard = div('card');
    decCard.innerHTML = '<div class="card-title"><span class="num"><i class="fa-solid fa-list-check" aria-hidden="true"></i></span> Decisiones oficiales del viaje</div>';
    if (typeof decisionProgress === 'function') {
      const prog = decisionProgress();
      const decided = prog.items.filter(it => !!it.record);
      const pills = div('mt-decision-context-pills');
      if (decided.length) {
        decided.forEach(it => {
          const p = document.createElement('button');
          p.type = 'button'; p.className = 'mt-decision-pill';
          p.innerHTML = `<i class="fa-solid ${decisionRoleIcon(it.q)}" aria-hidden="true"></i> <b>${esc(decisionShortRoleLabel(it.q, it.record.label))}:</b> <span>${esc(formatDecisionValue(it.q, it.record.value))}</span>`;
          p.onclick = () => openDecisionsFor(it.qid);
          pills.append(p);
        });
      } else {
        pills.append(div('mt-work-note', 'Todavía no hay acuerdos oficiales fijados.'));
      }
      const goBtns = div('mt-cr-inline-row');
      goBtns.style.marginTop = '10px';
      const bDec = document.createElement('button');
      bDec.type = 'button'; bDec.className = 'btn-pc'; bDec.textContent = 'Gestionar Decisiones →';
      bDec.onclick = () => { if (typeof switchMode === 'function') switchMode('decisions'); };
      const bSol = document.createElement('button');
      bSol.type = 'button'; bSol.className = 'btn-propose'; bSol.textContent = 'Abrir Soluciones con los datos actuales →';
      bSol.onclick = () => { if (typeof openSolutionsView === 'function') openSolutionsView(); };
      goBtns.append(bDec, bSol);
      decCard.append(pills, goBtns);
    }
    host.append(decCard);

    // 2. Simulador rápido de bajas sin tocar los datos reales
    const simCard = div('card');
    simCard.innerHTML = `
      <div class="card-title"><span class="num"><i class="fa-solid fa-sliders" aria-hidden="true"></i></span> Simulador privado de escenarios (no guarda cambios)</div>
      <p class="mt-work-note">Desmarca temporalmente a viajeros para comprobar cómo cambian la cuota por persona y las soluciones factibles del motor.</p>
    `;
    const list = div('mt-scenario-people');
    for (const t of travelers) {
      const lbl = document.createElement('label');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = crState.simAbsent.has(t.key);
      const ic = document.createElement('i');
      ic.className = 'fa-solid ' + (cb.checked ? 'fa-user-xmark' : 'fa-user-check');
      const name = div('mt-scenario-person-name', t.label);
      const st = div('mt-scenario-person-status', cb.checked ? 'Excluido sim.' : 'Incluido');
      lbl.classList.toggle('absent', cb.checked);
      cb.onchange = () => {
        if (cb.checked) crState.simAbsent.add(t.key); else crState.simAbsent.delete(t.key);
        renderControlRoom();
      };
      lbl.append(cb, ic, name, st);
      list.append(lbl);
    }
    simCard.append(list);

    const simTravelers = travelers.filter(t => !crState.simAbsent.has(t.key) && t.profile?.attendance !== 'declined');
    const simEco = root.ControlRoomModel.computeEconomics({ travelers: simTravelers, vehicles: crData.vehicles, ledger: crData.ledger });
    const simData = root.ControlRoomModel.buildEffectiveDataset({
      schema,
      respuestas,
      respondentes,
      censusDir,
      controlRoom: crData,
      scopeMode: crState.scopeMode === 'direct_only' ? 'with_communicated' : crState.scopeMode,
      excludeKeys: [...crState.simAbsent],
    });

    const out = div('mt-cr-sim-out');
    let solSummary = 'Sin fechas evaluables en este esquema.';
    try {
      const ss = typeof ResultsWorkspace !== 'undefined' ? ResultsWorkspace.scopes() : [];
      const primary = ss[0];
      if (primary) {
        const res = Engine.runScoped(primary.questions, simData.respuestas, simData.respondentes, {});
        if (res.soluciones.length) {
          solSummary = res.soluciones.slice(0, 3).map((s, i) =>
            `#${i + 1}: ${fmtShortDate(s.fIni)}–${fmtShortDate(s.fFin)} (${s.N} pers.${s.pMaxGrupo != null ? `, tope ≤ ${s.pMaxGrupo} €` : ''})`
          ).join(' · ');
        } else {
          solSummary = 'Sin ventanas factibles en este escenario.';
        }
      }
    } catch (_) {}

    out.innerHTML = `
      <div class="mt-cr-mini-kpis">
        <div><small>Asistentes simulados</small><strong>${simTravelers.length} de ${travelers.length}</strong></div>
        <div><small>Coste previsto / persona</small><strong>${euro(simEco.totals.perPersonAttending)}</strong></div>
        <div><small>Mejores soluciones del motor</small><strong>${esc(solSummary)}</strong></div>
      </div>
    `;
    const resetSim = document.createElement('button');
    resetSim.type = 'button'; resetSim.className = 'btn-pc'; resetSim.textContent = 'Restablecer simulación';
    resetSim.onclick = () => { crState.simAbsent.clear(); renderControlRoom(); };
    simCard.append(out, resetSim);
    host.append(simCard);
  }

  // ── Render principal ──────────────────────────────────────────────────────
  function renderControlRoom() {
    bindCrModalChrome();
    const host = $('control-room-container');
    if (!host) return;
    if (!user || typeof decisionOrganizer !== 'function' || !decisionOrganizer()) {
      host.replaceChildren();
      return;
    }

    const active = document.activeElement;
    const restoreSearchPos = (active && active.id === 'cr-search-input') ? active.selectionStart : null;
    if (active && host.contains(active) && active.matches('input[type="text"],input[type="search"],input[type="number"],textarea') && !active.dataset.crAllowRerender) {
      // No destruir foco mientras escribe en un campo de texto/búsqueda
      return;
    }

    const ctx = getCurrentContext();
    updateControlBadges(ctx);
    host.replaceChildren();

    // Cabecera de Sala de control
    const head = div('card mt-cr-header');
    head.innerHTML = `
      <div class="mt-cr-header-top">
        <div>
          <div class="card-title"><span class="num"><i class="fa-solid fa-gauge-high" aria-hidden="true"></i></span> Sala de control del organizador</div>
          <p class="mt-work-note">Privada para tu cuenta de organizador. Las respuestas originales de los participantes nunca se sobrescriben.</p>
        </div>
      </div>
    `;

    const topRight = div('mt-cr-header-actions');
    const scopeSel = document.createElement('select');
    scopeSel.setAttribute('aria-label', 'Datos utilizados por el motor matemático');
    [['direct_only', 'Motor: Solo directas'], ['with_communicated', 'Motor: + Comunicadas'], ['with_estimates', 'Motor: + Estimaciones (privado)']].forEach(([v, l]) => scopeSel.append(new Option(l, v)));
    scopeSel.value = crState.scopeMode;
    scopeSel.onchange = () => {
      crState.scopeMode = scopeSel.value;
      if (typeof renderResultados === 'function' && activeMode === 'consensus') renderResultados();
      renderControlRoom();
    };
    const btnSol = document.createElement('button');
    btnSol.type = 'button'; btnSol.className = 'btn-propose';
    btnSol.innerHTML = '<i class="fa-solid fa-diagram-project" aria-hidden="true"></i> Ver Soluciones';
    btnSol.onclick = () => { if (typeof openSolutionsView === 'function') openSolutionsView(); };
    const btnSync = document.createElement('button');
    btnSync.type = 'button'; btnSync.className = 'btn-pc';
    btnSync.innerHTML = '<i class="fa-solid fa-rotate" aria-hidden="true"></i> Actualizar';
    btnSync.onclick = () => refreshControlRoom(true);
    topRight.append(scopeSel, btnSol, btnSync);
    head.querySelector('.mt-cr-header-top').append(topRight);

    if (crUsingLocal) {
      const warn = div('mt-cr-local-banner');
      warn.innerHTML = '<span><i class="fa-solid fa-database" aria-hidden="true"></i> <b>Modo respaldo local activo:</b> la migración <code>001_control_room_up.sql</code> aún no está aplicada en Supabase. Tus cambios se guardan en este navegador y puedes exportarlos.</span>';
      const acts = div('mt-cr-inline-row');
      const expBtn = document.createElement('button');
      expBtn.type = 'button'; expBtn.className = 'btn-pc'; expBtn.textContent = 'Exportar JSON';
      expBtn.onclick = () => {
        const blob = new Blob([JSON.stringify(crData, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a'); a.href = url; a.download = `metatio-control-${user.eid}.json`;
        document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      };
      const impBtn = document.createElement('button');
      impBtn.type = 'button'; impBtn.className = 'btn-pc'; impBtn.textContent = 'Importar JSON';
      impBtn.onclick = () => {
        const inp = document.createElement('input');
        inp.type = 'file'; inp.accept = 'application/json';
        inp.onchange = async () => {
          const f = inp.files?.[0];
          if (!f) return;
          try {
            const parsed = JSON.parse(await f.text());
            crData = { profiles: parsed.profiles || [], delegated: parsed.delegated || [], vehicles: parsed.vehicles || [], ledger: parsed.ledger || [] };
            saveLocalFallback(user.eid, crData);
            crVersion++;
            renderControlRoom();
            showStatus('Respaldo local importado.', 'ok');
          } catch (_) { showStatus('Archivo JSON inválido.', 'err'); }
        };
        inp.click();
      };
      acts.append(expBtn, impBtn);
      warn.append(acts);
      head.append(warn);
    } else {
      const pendingLocal = loadLocalFallback(user.eid);
      if (pendingLocal.profiles.length || pendingLocal.delegated.length || pendingLocal.vehicles.length || pendingLocal.ledger.length) {
        const syncBanner = div('mt-cr-local-banner');
        syncBanner.innerHTML = '<span><i class="fa-solid fa-cloud-arrow-up" aria-hidden="true"></i> Hay datos locales guardados antes de activar la base de datos. ¿Quieres subirlos ahora?</span>';
        const btnUp = document.createElement('button');
        btnUp.type = 'button'; btnUp.className = 'btn-propose'; btnUp.textContent = 'Subir datos locales al servidor';
        btnUp.onclick = () => syncLocalToServer().catch(e => showStatus(e.message, 'err'));
        syncBanner.append(btnUp);
        head.append(syncBanner);
      }
    }

    if (crError && !crUsingLocal) {
      const err = div('mt-work-note', 'Error cargando Sala de control: ' + crError);
      head.append(err);
    }

    // Sub-pestañas
    const tabs = div('mt-cr-tabs');
    const tabDefs = [
      ['overview', 'Resumen', 'fa-bell', ctx.alerts.filter(a => a.severity !== 'info').length],
      ['matrix', 'Viajeros y Matriz', 'fa-table-cells', ctx.effective.discrepancies.filter(d => d.resolution === 'unresolved').length],
      ['logistics', 'Logística', 'fa-car-side', 0],
      ['economics', 'Economía y Cuentas', 'fa-wallet', 0],
      ['planner', 'Plan y Simulador', 'fa-sliders', 0],
    ];
    for (const [k, l, ic, cnt] of tabDefs) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mt-cr-tab' + (crState.tab === k ? ' active' : '');
      b.innerHTML = `<i class="fa-solid ${ic}" aria-hidden="true"></i> <span>${l}</span>${cnt > 0 ? `<b class="mt-cr-tab-cnt">${cnt}</b>` : ''}`;
      b.onclick = () => { crState.tab = k; renderControlRoom(); };
      tabs.append(b);
    }
    head.append(tabs);
    host.append(head);

    if (crState.tab === 'overview') renderOverviewTab(host, ctx);
    else if (crState.tab === 'matrix') renderMatrixTab(host, ctx);
    else if (crState.tab === 'logistics') renderLogisticsTab(host, ctx);
    else if (crState.tab === 'economics') renderEconomicsTab(host, ctx);
    else renderPlannerTab(host, ctx);

    if (restoreSearchPos != null) {
      const s = $('cr-search-input');
      if (s) { s.focus(); try { s.setSelectionRange(restoreSearchPos, restoreSearchPos); } catch (_) {} }
    }
  }

  root.refreshControlRoom = refreshControlRoom;
  root.renderControlRoom = renderControlRoom;
  root.getControlRoomProjection = getControlRoomProjection;
  root.renderControlScopeBar = renderControlScopeBar;
  root.ControlRoom = {
    refresh: refreshControlRoom,
    render: renderControlRoom,
    getProjectedInput: getControlRoomProjection,
    state: crState,
    data: () => crData,
  };
})(window);
