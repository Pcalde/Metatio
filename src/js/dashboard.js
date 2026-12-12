// Escritorio global: DOM seguro, datos autorizados por metatio_action.
let mtData=null, mtOwner=null;
const mtEl=(tag,text,cls)=>{const e=document.createElement(tag); if(text!=null)e.textContent=text;if(cls)e.className=cls;return e;};
function mtButton(text,fn,cls='btn-propose') {const b=mtEl('button',text,cls);b.type='button';b.addEventListener('click',()=>globalTask(b,fn));return b;}
function mtLine(host,text,meta) {const row=mtEl('div',null,'mt-feed-row');row.append(mtEl('div',text));if(meta)row.append(mtEl('small',meta));host.append(row);return row;}
function mtEmpty(host,text){host.replaceChildren(mtEl('p',text,'trips-note'));}
function mtRpc(action,data={}){return globalRpc('metatio_action',{p_action:action,p_data:data});}
async function mtAct(action,data,message){await mtRpc(action,data);await refreshGlobalProfile();globalStatus(message||'Cambios guardados.');}
function mtReset(){mtData=null;mtOwner=null;for(const id of ['mt-events','mt-inbox','mt-contact-list','mt-pending'])$(id)?.replaceChildren();if($('mt-code'))$('mt-code').textContent='—';if($('mt-count'))$('mt-count').textContent='';if($('mt-name'))$('mt-name').value='';}
// Distinguish RPC failures from invalid responses and DOM rendering errors.
async function mtLoad(version) {
 const owner=_globalAccount?.id;
 if(!owner)return;
 const current=()=>version===_globalRefreshVersion&&_globalAccount?.id===owner;
 let stage='servidor';
 try {
  const data=await mtRpc('dashboard');
  if(!current())return;
  stage='respuesta';
  if(!data||typeof data!=='object'||!data.profile||typeof data.profile.code!=='string'||!data.profile.code.trim()||typeof data.profile.name!=='string')throw new Error('El perfil no contiene un código personal o nombre válido.');
  for(const key of ['trips','events','contacts','requests'])if(!Array.isArray(data[key]))throw new Error('El campo '+key+' no es una lista.');
  stage='interfaz';
  for(const id of ['global-display-name','mt-name','mt-code','mt-count','mt-events','mt-pending','mt-inbox','mt-contact-list'])if(!$(id))throw new Error('Falta el elemento #'+id+' en index.html.');
  mtData=data;mtOwner=owner;mtRender();return data;
 } catch(e) {
  if(!current())return null;
  const detail=e?.message||String(e);
  console.error('[Metatio] Panel global ('+stage+'): '+detail,e);
  mtReset();
  const message='No se pudo cargar el panel ('+stage+'). '+detail+' Pulsa Actualizar.';
  for(const id of ['mt-events','mt-inbox','mt-contact-list','mt-pending']){const el=$(id);if(el)mtEmpty(el,message);}
  globalStatus(message);
  return null;
 }
}
function mtRender(){if(!mtData)return;const {profile,trips,events,contacts,requests}=mtData;
 $('global-display-name').textContent=profile.name;
 if(document.activeElement!==$('mt-name'))$('mt-name').value=profile.name;
 $('mt-code').textContent=profile.code;
 const unseen=events.filter(e=>Date.parse(e.created_at)>(Number.isFinite(Date.parse(profile.seen_at))?Date.parse(profile.seen_at):0)).length;
 const actDetails=$('mt-activity-details'); if(actDetails && unseen>0) actDetails.open=true;
 const count=unseen+requests.filter(r=>r.incoming).length+contacts.filter(c=>c.incoming&&c.status==='pending').length;
 $('mt-count').textContent=count?`(${count} novedades)`:'';
 const feed=$('mt-events');feed.replaceChildren();
 const verbs={response_new:'ha enviado su primera respuesta',response_update:'ha actualizado sus respuestas',member_join:'se ha incorporado',question_change:'Pregunta modificada',proposal:'ha enviado una propuesta',comment:'ha publicado en el debate'};
 for(const ev of events){const actor=ev.actor||'Un participante';const title=ev.kind==='question_change'?`${verbs[ev.kind]}: ${ev.detail}`:`${actor} ${verbs[ev.kind]||'ha actualizado el viaje'}`;const row=mtLine(feed,title,`${ev.titulo} · ${new Date(ev.created_at).toLocaleString('es-ES')}`);row.append(mtButton('Abrir viaje',()=>entrarViajeGlobal(ev.eid),'btn-link-like'));}
 if(!events.length)mtEmpty(feed,'Las nuevas respuestas, propuestas y cambios aparecerán aquí.');
 const pending=$('mt-pending');pending.replaceChildren();for(const t of trips.filter(t=>!t.mine))mtLine(pending,`Responder: ${t.title}`).append(mtButton('Abrir',()=>entrarViajeGlobal(t.eid),'btn-link-like'));if(!pending.children.length)mtEmpty(pending,'No tienes cuestionarios pendientes de una primera respuesta.');
 const inbox=$('mt-inbox');inbox.replaceChildren();
 for(const c of contacts.filter(c=>c.status==='pending'&&c.incoming)){const row=mtLine(inbox,`${c.name} quiere añadirte a sus contactos`);row.append(mtButton('Aceptar',()=>mtAct('contact_accept',{id:c.id})),mtButton('Rechazar',()=>mtAct('contact_reject',{id:c.id}),'btn-link-like'));}
 for(const r of requests){const row=mtLine(inbox,r.kind==='invite'?`${r.name} · Invitación a ${r.title}`:r.incoming?`${r.name} solicita entrar en ${r.title}`:`Solicitud enviada: ${r.title}`,r.kind==='request'?`${r.alias}${r.note?' · '+r.note:''}`:r.incoming?'Pendiente de tu aceptación':'Pendiente');if(!r.incoming)continue;
 if(r.kind==='invite'){const wrap=mtEl('div',null,'mt-inline-accept');const inp=mtEl('input');inp.type='text';inp.maxLength=40;inp.value=profile.name||'';inp.placeholder='Tu nombre en el viaje';inp.setAttribute('aria-label','Tu nombre dentro del viaje');wrap.append(inp,mtButton('Aceptar',async()=>{const alias=inp.value.trim();if(!alias)throw new Error('Indica tu nombre en el viaje.');await mtAct('trip_accept',{id:r.id,alias},'Invitación aceptada.');}),mtButton('Rechazar',()=>mtAct('trip_reject',{id:r.id}),'btn-link-like'));row.append(wrap);}
 else{row.append(mtButton('Aceptar',()=>mtAct('trip_accept',{id:r.id,alias:r.alias},'Acceso aceptado.')),mtButton('Rechazar',()=>mtAct('trip_reject',{id:r.id}),'btn-link-like'));}}
 if(!inbox.children.length)mtEmpty(inbox,'No hay invitaciones ni solicitudes pendientes.');
 const host=$('mt-contact-list');host.replaceChildren();for(const c of contacts){if(c.status==='pending'&&c.incoming)continue;const row=mtLine(host,c.name,c.status==='accepted'?'Contacto':'Solicitud enviada');if(c.status==='accepted')row.append(mtButton('Invitar',async()=>{const list=trips.filter(t=>t.organizer);if(!list.length)throw new Error('No organizas ningún viaje todavía.');mtInvitePicker(row,c,list);},'btn-link-like'));const rmBtn=mtEl('button','Quitar','btn-link-like');rmBtn.type='button';rmBtn.addEventListener('click',()=>{if(row.querySelector('.mt-confirm-rm'))return;rmBtn.hidden=true;const bar=mtEl('span',null,'mt-inline-accept mt-confirm-rm');const yes=mtButton('Confirmar',()=>mtAct('contact_remove',{id:c.id},'Contacto eliminado.'),'btn-link-like');const no=mtEl('button','Cancelar','btn-link-like');no.type='button';no.onclick=()=>{bar.remove();rmBtn.hidden=false;};bar.append(yes,no);row.append(bar);});row.append(rmBtn);}if(!host.children.length)mtEmpty(host,'Aún no tienes contactos.');

}
function mtInvitePicker(row,c,trips){row.querySelector('.mt-invite-picker')?.remove();const box=mtEl('div',null,'mt-invite-picker');const select=mtEl('select');select.setAttribute('aria-label','Viaje al que invitar');for(const t of trips){const o=mtEl('option',t.title);o.value=t.eid;select.append(o);}box.append(select,mtButton('Enviar invitación',()=>mtAct('trip_invite',{eid:select.value,uid:c.uid,alias:c.name},'Invitación enviada.')));row.append(box);}
function mtDecorateTrip(row,trip){const t=mtData?.trips.find(t=>t.eid===trip.eid);if(!t)return;const p=mtEl('progress',null,'mt-progress');p.max=Math.max(1,t.total);p.value=t.answered;p.setAttribute('aria-label','Participación');row.append(p,mtEl('small',`${t.answered} de ${t.total} han respondido${t.mine?' · Ya has respondido':''}`,'mt-meta'));}
function bindMetatioDashboard(){
 const refreshIfIdle=()=>{if(!_globalAccount||_globalBusy||_globalRecovery||document.hidden||$('trips-screen').style.display==='none'||document.querySelector('#global-account-panel details[open]')||document.activeElement?.matches('input,select,textarea'))return;void refreshGlobalProfile();};
 setInterval(refreshIfIdle,45000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshIfIdle();});
const on=(id,fn)=>$(id)?.addEventListener('click',e=>void globalTask(e.currentTarget,fn));on('mt-save-name',async()=>{const name=globalVal('mt-name');await mtAct('profile',{name},'Nombre de perfil actualizado.');for(const id of ['global-join-name','global-new-name'])$(id).value=name;$('mt-profile-edit').open=false;});on('mt-add-contact',async()=>{await mtAct('contact_request',{code:globalVal('mt-friend-code')},'Solicitud enviada.');$('mt-friend-code').value='';});on('mt-copy-code',async()=>{if(!mtData)throw new Error('El código no está disponible.');await navigator.clipboard.writeText(mtData.profile.code);globalStatus('Código copiado.');});on('mt-mark-seen',()=>mtAct('seen',{},'Actividad marcada como leída.'));document.querySelectorAll('[data-mt-target]').forEach(b=>b.addEventListener('click',()=>{const el=$(b.dataset.mtTarget);if(el.tagName==='DETAILS')el.open=true;el.scrollIntoView({block:'nearest',behavior:'smooth'});}));}
