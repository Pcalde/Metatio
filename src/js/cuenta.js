// ══════════════════════════════════════════════════════════════════════════
//  MODAL "MI CUENTA" — src/js/cuenta.js
//  Permite cambiar nombre y contraseña (PIN) desde el menú lateral, y fijar
//  el punto de partida personal ("¿desde dónde sales el día del viaje?"),
//  que alimenta el mapa (distancias a los destinos) vía setPuntoPartida().
//  Requiere: update_profile (schema.sql), sha256 (crypto.js), session helpers.
// ══════════════════════════════════════════════════════════════════════════

function openAccountModal() {
  const backdrop = $('account-modal-backdrop');
  if (!backdrop || !user) return;
  if ($('acc-nombre')) $('acc-nombre').value = user.nombre || '';
  if ($('acc-pin'))    $('acc-pin').value    = '';
  if ($('account-recovery-output')) $('account-recovery-output').value = '';
  const wPin = $('acc-pin') && $('acc-pin').closest('.login-field');
  if (wPin) wPin.style.display = (user.global || perfilEstaActivo()) ? 'none' : '';
  const p = puntoPartida();
  if ($('acc-partida')) {
    $('acc-partida').placeholder = p
      ? `Actual: ${p.lat.toFixed(4)}, ${p.lng.toFixed(4)} (${p.texto || 'sin etiqueta'})`
      : 'p.ej. Calle Mayor 1, Madrid';
    $('acc-partida').value = '';
  }
  accountStatus('', 'ok');
  backdrop.hidden = false;
  backdrop.style.removeProperty('display');
  document.body.classList.add('map-modal-open');
}

function closeAccountModal() {
  const backdrop = $('account-modal-backdrop');
  if (backdrop) {
    backdrop.hidden = true;
    backdrop.style.setProperty('display', 'none', 'important');
  }
  document.body.classList.remove('map-modal-open');
}

function accountStatus(msg, kind) {
  const el = $('account-status');
  if (!el) return;
  el.textContent = msg;
  el.className = 'account-status' + (msg ? ' show ' + (kind || 'err') : '');
}

async function resolvePartidaCoords() {
  const q = ($('acc-partida')?.value || '').trim();
  if (!q) return null;
  const c = parseCoordStr(q);
  if (c) return { coords: c, texto: q };
  try {
    const res = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&q='
      + encodeURIComponent(q), { headers: { 'Accept-Language': 'es' } });
    const arr = await res.json();
    if (arr && arr.length) return { coords: { lat: parseFloat(arr[0].lat), lng: parseFloat(arr[0].lon) }, texto: arr[0].display_name };
  } catch (e) { /* sin red: se ignora el punto de partida */ }
  return { error: 'No se encontró «' + q + '» en el mapa' };
}

async function saveAccountChanges() {
  if (!user) return;
  const btn = $('btn-account-save');
  const nuevoNombre = ($('acc-nombre')?.value || '').trim();
  const nuevoPin = (user.global || perfilEstaActivo()) ? '' : ($('acc-pin')?.value || '').trim();

  accountStatus('', 'ok');
  if (!nuevoNombre)              { accountStatus('El nombre no puede estar vacío.'); return; }
  if (nuevoPin && (nuevoPin.length < 4 || nuevoPin.length > 64)) {
    accountStatus('La nueva contraseña debe tener al menos 4 caracteres.'); return;
  }

  // Resolver primero el punto de partida (si se ha escrito algo) para no
  // llamar al servidor si la geocodificación falla.
  let partida = null;
  const q = ($('acc-partida')?.value || '').trim();
  if (q) {
    accountStatus('Buscando ubicación…', 'ok');
    partida = await resolvePartidaCoords();
    if (partida && partida.error) { accountStatus(partida.error); return; }
  }

  btn.disabled = true; btn.textContent = 'Guardando…';
  try {
    const id = { eid: user.eid, nombre: user.nombre, pinHash: user.pinHash };
    let finalName = user.nombre;

    const changedName = nuevoNombre !== user.nombre;
    const changedPin  = !!nuevoPin;
    // Una identidad guardada no se modifica sin poder actualizar su monedero.
    if ((changedName || changedPin) && !user.global && !perfilEstaActivo()) {
      throw new Error('Desbloquea tu perfil en Mis viajes antes de modificar este acceso guardado.');
    }
    if (changedName && user.global) {
      const oldDraft = participantDraftKey(user);
      if (draftDirty) saveDraft();
      const res = await api({action:'update_profile', ...id, nuevoNombre});
      finalName = res.nombre || nuevoNombre; user.nombre = finalName;
      await renameSavedSession(finalName);
      const draft = localStorage.getItem(oldDraft);
      if (draft && oldDraft !== participantDraftKey(user)) { localStorage.setItem(participantDraftKey(user), draft); localStorage.removeItem(oldDraft); }
      const meta = viajesGuardados()[user.eid];
      if (perfilEstaActivo() && meta?.nombre?.toLowerCase() === id.nombre.toLowerCase()) perfilActualizarNombre(user.eid,finalName);
      const datos = await api({action:'all',eid:user.eid,nombre:finalName,pinHash:user.pinHash});
      lastRaw = JSON.stringify(datos); applyData(datos);
    } else if (changedName || changedPin) {
      const nuevoPinHash = changedPin ? await sha256(nuevoPin + '|' + user.eid) : null;
      const credential = nuevoPinHash || await getCredViaje(user.eid);
      if (!credential) throw new Error('Guarda este acceso en tu perfil antes de modificarlo.');
      const oldDraft = participantDraftKey(user);
      if (draftDirty) saveDraft();
      const res = await accessTransaction(user.eid, nuevoNombre, credential, {
        action: 'update_profile', ...id,
        nuevoNombre: changedName ? nuevoNombre : null,
        nuevoPinHash,
      });
      finalName = res.nombre || nuevoNombre || user.nombre;
      user.nombre = finalName;
      await beginSession(finalName, user.eid, credential);
      const draft = localStorage.getItem(oldDraft);
      if (draft && oldDraft !== participantDraftKey(user)) {
        localStorage.setItem(participantDraftKey(user), draft); localStorage.removeItem(oldDraft);
      }
      if (changedName) {
        await renameSavedSession(finalName);          // sesión guardada usa el nuevo nombre
        respondentes.forEach(r => { if (r.nombre.toLowerCase() === id.nombre.toLowerCase()) r.nombre = finalName; });
        respuestas.forEach(r => { if (r.nombre.toLowerCase() === id.nombre.toLowerCase()) r.nombre = finalName; });
        perfilActualizarNombre(user.eid, finalName);
      }
    }

    if (partida && partida.coords) setPuntoPartida({ lat: partida.coords.lat, lng: partida.coords.lng, texto: partida.texto });

    $('utag-nombre').textContent = user.nombre;
    if ($('acc-pin')) $('acc-pin').value = '';
    if (typeof renderParticipants === 'function') renderParticipants();
    if (typeof renderAllQuestions === 'function') renderAllQuestions();
    if (typeof restoreDraft === 'function') restoreDraft();
    if (typeof refreshMapMarkers === 'function' && _mapaInstance) refreshMapMarkers();
    if (activeMode === 'consensus'    && typeof renderResultados === 'function')             renderResultados();
    if (activeMode === 'reformulario' && typeof renderReformularioInteractivo === 'function') renderReformularioInteractivo();

    accountStatus('Cambios guardados ✓', 'ok');
    setTimeout(closeAccountModal, 900);
  } catch (e) {
    accountStatus(e.message || 'Error al guardar');
  } finally {
    btn.disabled = false; btn.textContent = 'Guardar cambios →';
  }
}

let _accountModalBound = false;

function bindAccountModal() {
  if (_accountModalBound) return;
  const backdrop = $('account-modal-backdrop');
  if (!backdrop) return;
  _accountModalBound = true;

  backdrop.addEventListener('click', e => { if (e.target === backdrop) closeAccountModal(); });
  const btnClose = $('account-modal-close');
  if (btnClose) btnClose.addEventListener('click', closeAccountModal);

  const btnOpen = $('btn-account-modal');
  if (btnOpen) btnOpen.addEventListener('click', () => {
    if (typeof closeSideNav === 'function') closeSideNav();
    openAccountModal();
  });

  const btnSave = $('btn-account-save');
  if (btnSave) btnSave.addEventListener('click', saveAccountChanges);

  const btnGeo = $('acc-partida-geo');
  if (btnGeo) btnGeo.addEventListener('click', () => {
    if (!navigator.geolocation) { accountStatus('Geolocalización no disponible en este navegador.'); return; }
    accountStatus('Localizando…', 'ok');
    navigator.geolocation.getCurrentPosition(
      pos => {
        $('acc-partida').value = pos.coords.latitude.toFixed(4) + ',' + pos.coords.longitude.toFixed(4);
        accountStatus('Ubicación actual rellenada: pulsa Guardar cambios.', 'ok');
      },
      () => accountStatus('Permiso de ubicación denegado.')
    );
  });

  const btnLogout = $('btn-account-logout');
  if (btnLogout) btnLogout.addEventListener('click', () => { closeAccountModal(); logout(); });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !backdrop.hidden) closeAccountModal();
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bindAccountModal);
} else {
  bindAccountModal();
}
