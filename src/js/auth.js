// ── AUTH / SESIÓN ───────────────────────────────────────────────────────────

// Conmutador Entrar ⇄ Crear del login. Vive en main.js (bindCreateTripUI);
// auth.js lo necesita para forzar el modo «Entrar» al restaurar sesiones o
// recibir enlaces de invitación. window.setLoginMode se enlaza allí.
function _callSetLoginMode(isCreate) {
  if (typeof window.setLoginMode === 'function') { try { window.setLoginMode(isCreate); } catch (e) {} }
}

function showLoginErr(msg) {
  const el = $('login-error');
  el.textContent = msg;
  el.style.display = 'block';
}

function normEid(raw) {
  return raw.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
}

function _irATrips(msg) {
  const ls = $('login-screen'); if (ls) ls.style.display = 'none';
  if (typeof showTripsScreen === 'function') { showTripsScreen(); if (msg) tripsErr(msg); }
}

// Enlace para compartir: https://…/?e=<id-de-encuesta>
function eidDeLaUrl() {
  const e = new URLSearchParams(location.search).get('e');
  return e ? normEid(e.trim()) : '';
}

async function handleLogin() {
  const nombre = $('login-nombre').value.trim();
  const pin    = $('login-pin').value.trim();
  const eid    = normEid($('login-eid').value.trim());
  const btn    = $('btn-login');
  const recordar = $('login-recordar') ? $('login-recordar').checked : true;

  $('login-error').style.display = 'none';
  if (!nombre)        { showLoginErr('Escribe tu nombre'); return; }
  // El PIN admite dígitos y letras (mín. 4); la fuerza bruta se frena en el
  // servidor (límite de intentos + bcrypt), no con reglas client-side.
  if (pin.length < 4) { showLoginErr('El PIN debe tener al menos 4 caracteres'); return; }
  if (!eid)           { showLoginErr('Introduce el ID de la encuesta'); return; }

  btn.textContent = 'Cargando…'; btn.disabled = true;
  try {
    const pinHash = await sha256(pin + '|' + eid);
    const res     = await api({ action: 'entrar', eid, nombre, pinHash });
    user = { nombre: res.nombre, pinHash, eid }; // nombre canónico (el servidor ignora mayúsculas)
    // La credencial persiste SOLO cifrada con un secreto aleatorio de sesión
    // (nunca en claro). Con "recordar" desmarcado no se escribe nada en disco.
    await beginSession(res.nombre, eid, pinHash, { persist: recordar });
    // Guardar el acceso en «Mis viajes» (perfil local) si el usuario escribió
    // su contraseña local o ya tenía el perfil desbloqueado en esta sesión.
    if (typeof registrarViaje === 'function') {
      const passLocal = ($('login-perfil-pass')?.value || '').trim();
      try {
        if (passLocal || perfilEstaActivo()) {
          await registrarViaje(eid, passLocal, res.titulo || '');
        }
      } catch (eReg) { console.warn('Perfil:', eReg); showLoginErr(eReg.message); }
      const pwEl = $('login-perfil-pass');
      if (pwEl) pwEl.value = '';
    }
    lastRaw = JSON.stringify(res.datos);
    applyData(res.datos);
    enterSurvey();
  } catch (e) {
    console.warn('Login:', e);
    showLoginErr(e.message);
    btn.textContent = 'Entrar →'; btn.disabled = false;
  } finally {
    $('login-pin').value = '';   // el PIN no permanece en el DOM
  }
}

function tryRestoreSession() {
  // En localStorage solo hay: nombre, eid, token y el pinHash CIFRADO con un
  // secreto aleatorio de esta instalación (inutilizable sin él, y el secreto
  // va sellado bajo el token). Otro dispositivo no tiene nada de esto: allí
  // siempre se pide el PIN.
  const saved = getSavedSession();
  if (!saved) return;
  // Un enlace con ?e=<otra encuesta> manda sobre la sesión guardada
  const deLink = eidDeLaUrl();
  if (deLink && deLink !== saved.eid) return;

  $('login-nombre').value = saved.nombre;
  $('login-eid').value    = saved.eid;

  getSessionPinHash(saved.eid, saved.nombre).then(async pinHash => {
    if (!pinHash) { _irATrips(); return; }                       // sin credencial: login manual
    const btn = $('btn-login');
    btn.textContent = 'Cargando…'; btn.disabled = true;
    try {
      const datos = await api({ action: 'all', eid: saved.eid, nombre: saved.nombre, pinHash });
      user = { nombre: saved.nombre, pinHash, eid: saved.eid };
      lastRaw = JSON.stringify(datos);
      applyData(datos);
      enterSurvey();
    } catch (e) {
      console.warn('Restaurar sesión:', e);
      user = null;
      clearSession();
      _irATrips('Sesión caducada: entra desde tu perfil.');
    }
  });
}

function enterSurvey() {
  // El campo «Guardar en Mis viajes» se muestra en el login cuando puede
  // servir de algo: sin perfil todavía, o con el perfil ya desbloqueado.
  const pwWrap = $('login-perfil-wrap');
  if (pwWrap && typeof hayPerfilLocal === 'function') {
    pwWrap.style.display = (hayPerfilLocal() && !perfilEstaActivo()) ? 'none' : 'block';
  }
  $('login-screen').style.display  = 'none';
  $('survey-screen').style.display = 'block';
  if (typeof skippedQuestions !== 'undefined') skippedQuestions.clear();
  if (typeof setSurveyEditMode === 'function') setSurveyEditMode(false);
  if ($('btn-back-trips')) $('btn-back-trips').style.display = '';
  if (typeof renderAccessControls === 'function') renderAccessControls();
  $('utag-nombre').textContent = user.nombre;
  $('utag-eid').textContent    = '#' + user.eid;
  resetAusencias();
  if (typeof SEC_ESTADO !== 'undefined') SEC_ESTADO.idx = 0;
  // Cuestionario por secciones (secciones.js): renderiza, raíl, barra y paneles.
  if (typeof renderSecciones === 'function') renderSecciones();
  else renderAllQuestions();
  renderAusencias();
  restoreDraft();
  if (typeof refreshSecciones === 'function') setTimeout(refreshSecciones, 0);
  startPolling();
  if(typeof refreshDecisiones==='function')void refreshDecisiones();
  if(typeof refreshCensus==='function')void refreshCensus();
  window.MetatioGuide?.enteredTrip();
}

function logout() {
  stopPolling();
  clearTimeout(saveTimer);
  clearSession();
  try { localStorage.removeItem(LS_USER); } catch (e) {}
  user = null;
  if (typeof volverATrips === 'function') volverATrips(); else _resetUiToLogin('');
}

// Cierre de sesión no voluntario (revocado en otra pestaña): el registro ya
// fue revocado, solo hay que volver al login con un aviso.
function forcedLogout(msg) {
  stopPolling(); clearTimeout(saveTimer);
  user = null;
  if (typeof volverATrips === 'function') { volverATrips(); if (msg) tripsErr(msg); }
  else _resetUiToLogin(msg);
}

function _resetUiToLogin(msg) {
  schema = []; proscontras = []; respondentes = []; ausencias = []; lastRaw = '';
  resetAusencias();
  $('questions-container').innerHTML = '';
  $('ausencias-card').style.display  = 'none';
  $('survey-screen').style.display   = 'none';
  $('login-screen').style.display    = 'flex';
  const btn = $('btn-login');
  btn.textContent = 'Entrar →'; btn.disabled = false;
  if (msg) showLoginErr(msg);
}

function bindAuth() {
  const deLink = eidDeLaUrl();
  if (deLink) $('login-eid').value = deLink;
  $('btn-login').addEventListener('click', handleLogin);
  ['login-nombre', 'login-pin', 'login-eid'].forEach(id =>
    $(id).addEventListener('keydown', e => { if (e.key === 'Enter') handleLogin(); })
  );
  $('btn-logout').addEventListener('click', logout);
}