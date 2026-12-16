/* Shared explicit decisions & cross-view decision-making flow. Independent of raw responses; no mail credentials client-side. */
let decisionOwner='',decisionMap={},decisionAvailable=false,decisionBusy=false,decisionReadVersion=0,decisionRenderSig='',decisionErrorUntil=0,decisionStale=false,pendingFocusDecisionQid=null;

function decisionKey(){return user?`${user.eid}:${user.nombre.toLowerCase()}`:'';}
function decisionesActuales(){return decisionOwner===decisionKey()&&decisionAvailable?decisionMap:{};}
function decisionForQuestion(qid){if(!qid)return null;const map=decisionesActuales();return Object.hasOwn(map,qid)?map[qid]:null;}
function decisionOrganizer(){return !!user&&respondentes.some(r=>r.nombre.toLowerCase()===user.nombre.toLowerCase()&&r.organizer===true);}
function decisionSupported(q){return !!q&&!q.config?.esEncabezado&&(q.tipo==='disponibilidad'||(['checkbox','voto-ponderado','probabilidad-opcion','casas','radio'].includes(q.tipo)&&!q.config?.conditionalStepper&&(q.opciones||[]).length));}

function sameDecisionValue(a,b){
  if(!a||!b)return false;
  if(a.desde||b.desde||a.hasta||b.hasta)return String(a.desde||'')===String(b.desde||'')&&String(a.hasta||'')===String(b.hasta||'');
  if(Object.hasOwn(a,'option')||Object.hasOwn(b,'option'))return String(a.option??'')===String(b.option??'');
  return JSON.stringify(a)===JSON.stringify(b);
}

function formatDecisionValue(q,v){
  if(!v)return '—';
  if(v.desde&&v.hasta){
    const range=typeof fmtShortDate==='function'?`${fmtShortDate(v.desde)} – ${fmtShortDate(v.hasta)}`:`${v.desde} – ${v.hasta}`;
    const diff=typeof diffDaysISO==='function'?diffDaysISO(v.desde,v.hasta):null;
    const days=Number.isFinite(diff)&&diff>=0?diff+1:0;
    return days>0?`${range} (${days} día${days===1?'':'s'})`:range;
  }
  if(Object.hasOwn(v,'option')&&v.option!=null&&v.option!==''){
    const key=String(v.option);
    if(q&&Array.isArray(q.opciones)&&typeof Esquema!=='undefined'){
      const found=q.opciones.find(op=>Esquema.optVal(q,op)===key);
      if(found)return Esquema.normalizeOption(q,found).label;
    }
    return v.label||key;
  }
  return v.label||v.option||'—';
}

function decisionText(v,q=null){return formatDecisionValue(q,v);}

function decisionOptionKeyForStudyItem(q,item){
  if(!item)return '';
  if(item.key!=null&&item.key!=='')return String(item.key);
  const label=String(item.label||'');
  if(q&&Array.isArray(q.opciones)&&typeof Esquema!=='undefined'){
    const match=q.opciones.find(op=>Esquema.normalizeOption(q,op).label===label||Esquema.optVal(q,op)===label);
    if(match)return Esquema.optVal(q,match);
  }
  return label;
}

function engineDecisionRoles(scopeQs=null){
  const list=Array.isArray(scopeQs)?scopeQs:schema;
  if(typeof DecisionModel==='undefined')return {fechas:null,plan:null,alojamiento:null};
  const fechas=list.find(q=>DecisionModel.role(q)==='fechas')||null;
  const plan=list.find(q=>DecisionModel.role(q)==='preferencia'&&['checkbox','voto-ponderado','probabilidad-opcion'].includes(q.tipo))||null;
  const alojamiento=list.find(q=>DecisionModel.role(q)==='alojamiento')||null;
  return {fechas,plan,alojamiento};
}

function isEngineConstrainedQuestion(q){
  if(!q)return false;
  const r=engineDecisionRoles(schema);
  return r.fechas?.id===q.id||r.plan?.id===q.id||r.alojamiento?.id===q.id;
}

function decisionRoleIcon(q){
  if(!q)return 'fa-list-check';
  const role=typeof DecisionModel!=='undefined'?DecisionModel.role(q):'';
  if(role==='fechas'||q.tipo==='disponibilidad')return 'fa-calendar-days';
  if(role==='alojamiento'||q.tipo==='casas')return 'fa-house';
  if(role==='presupuesto')return 'fa-wallet';
  if(role==='transporte')return 'fa-car-side';
  return 'fa-list-check';
}

function decisionShortRoleLabel(q,recordLabel=''){
  const role=typeof DecisionModel!=='undefined'?DecisionModel.role(q):'';
  if(role==='fechas'||q?.tipo==='disponibilidad')return 'Fechas';
  if(role==='alojamiento'||q?.tipo==='casas')return 'Alojamiento';
  const r=engineDecisionRoles(schema);
  if(q&&r.plan?.id===q.id)return 'Plan';
  const raw=(q?.label||recordLabel||'Acuerdo').replace(/^[¿¡]+|[?!]+$/g,'').trim();
  return raw.length>26?raw.slice(0,25)+'…':raw;
}

function decisionProgress(){
  const map=decisionesActuales();
  const qs=schema.filter(decisionSupported);
  const items=[];
  for(const q of qs)items.push({qid:q.id,q,record:Object.hasOwn(map,q.id)?map[q.id]:null,missing:false});
  for(const id of Object.keys(map)){
    if(!qs.some(q=>q.id===id)){
      items.push({qid:id,q:schema.find(x=>x.id===id)||{id,label:map[id]?.label||id},record:map[id],missing:true});
    }
  }
  const decided=items.filter(it=>!!it.record).length;
  const total=items.length;
  return {decided,total,pending:Math.max(0,total-decided),items};
}

function extractSolutionDecisionItems(sol,scope=null){
  if(!sol)return [];
  const scopeQs=(scope&&Array.isArray(scope.questions)&&scope.questions.length)?scope.questions:schema;
  const roles=engineDecisionRoles(scopeQs);
  const items=[];

  if(roles.fechas&&decisionSupported(roles.fechas)&&sol.fIni&&sol.fFin){
    const val={desde:sol.fIni,hasta:sol.fFin};
    const current=decisionForQuestion(roles.fechas.id);
    const same=!!current&&sameDecisionValue(current.value,val);
    items.push({
      qid:roles.fechas.id,
      q:roles.fechas,
      role:'fechas',
      roleLabel:'Fechas',
      icon:'fa-calendar-days',
      value:val,
      display:formatDecisionValue(roles.fechas,val),
      current,
      sameAsCurrent:same,
      hasConflict:!!current&&!same,
      alternatives:[]
    });
  }

  if(roles.plan&&decisionSupported(roles.plan)&&Array.isArray(sol.planesEvaluados)&&sol.planesEvaluados.length){
    const top=sol.planesEvaluados[0];
    const val={option:top.key};
    const current=decisionForQuestion(roles.plan.id);
    const same=!!current&&sameDecisionValue(current.value,val);
    items.push({
      qid:roles.plan.id,
      q:roles.plan,
      role:'plan',
      roleLabel:'Plan',
      icon:'fa-list-check',
      value:val,
      display:top.label,
      current,
      sameAsCurrent:same,
      hasConflict:!!current&&!same,
      alternatives:sol.planesEvaluados.slice(0,5).map(p=>({
        value:{option:p.key},
        key:String(p.key),
        label:`${p.label} (${p.apoyosTotal} apoyos)`
      }))
    });
  }

  if(roles.alojamiento&&decisionSupported(roles.alojamiento)&&sol.casasSonCoherentes!==false){
    const viable=(sol.casasEvaluadas||[]).filter(h=>h.viable);
    const pref=viable.find(h=>h.key===sol.alojamientoPropuesto)||viable[0]||null;
    if(pref){
      const val={option:pref.key};
      const current=decisionForQuestion(roles.alojamiento.id);
      const same=!!current&&sameDecisionValue(current.value,val);
      const fmtPrice=v=>v!=null&&Number.isFinite(Number(v))?` (${Math.round(Number(v))} €/pers)`:'';
      items.push({
        qid:roles.alojamiento.id,
        q:roles.alojamiento,
        role:'alojamiento',
        roleLabel:'Alojamiento',
        icon:'fa-house',
        value:val,
        display:pref.nombre+fmtPrice(pref.p_coop),
        current,
        sameAsCurrent:same,
        hasConflict:!!current&&!same,
        alternatives:viable.slice(0,6).map(h=>({
          value:{option:h.key},
          key:String(h.key),
          label:h.nombre+fmtPrice(h.p_coop)
        }))
      });
    }
  }

  return items;
}

function solutionDecisionMatch(sol,scope=null){
  const items=extractSolutionDecisionItems(sol,scope);
  if(!items.length)return 'none';
  if(items.some(it=>it.hasConflict))return 'conflict';
  if(items.every(it=>it.sameAsCurrent))return 'full';
  if(items.some(it=>it.sameAsCurrent))return 'partial';
  return 'none';
}

function getDecisionSuggestions(q){
  if(!q)return {kind:'none',items:[],emptyNote:'',sourceView:'consensus'};
  if(q.tipo==='disponibilidad'){
    const items=[];
    let fallbackDays=[];
    if(typeof ResultsWorkspace!=='undefined'&&typeof ResultsWorkspace.scopes==='function'&&typeof ResultsWorkspace.calculate==='function'){
      const all=ResultsWorkspace.scopes();
      const scope=all.find(s=>!s.partial&&s.questions.some(x=>x.id===q.id))
        ||all.find(s=>s.id==='legacy'&&s.questions.some(x=>x.id===q.id))
        ||all.find(s=>s.questions.some(x=>x.id===q.id));
      if(scope){
        try{
          const r=ResultsWorkspace.calculate(scope);
          const seen=new Set();
          for(const s of (r.soluciones||[])){
            const key=`${s.fIni}|${s.fFin}`;
            if(seen.has(key))continue;
            seen.add(key);
            const val={desde:s.fIni,hasta:s.fFin};
            items.push({
              value:val,
              label:formatDecisionValue(q,val),
              meta:`${s.N} pers.${s.alojamientoPropuesto?' · '+s.alojamientoPropuesto:''}`,
              isLeader:items.length===0,
              isTie:false
            });
            if(items.length>=3)break;
          }
        }catch(_e){}
      }
    }
    if(!items.length&&typeof DecisionModel!=='undefined'){
      try{
        const st=DecisionModel.studies(schema,respuestas,respondentes).find(x=>x.qid===q.id);
        const days=(st?.dates?.days||[]).slice(0,3);
        fallbackDays=days.map((d,idx)=>({
          value:{desde:d.date,hasta:d.date},
          label:typeof fmtShortDate==='function'?fmtShortDate(d.date):d.date,
          meta:`${d.count}/${st.dates.known} disponibles (día suelto)`,
          isLeader:idx===0,
          isTie:days.length>1&&d.count===days[0].count&&idx>0
        }));
      }catch(_e){}
    }
    return {
      kind:'dates',
      items:items.length?items:fallbackDays,
      emptyNote:items.length?'':fallbackDays.length?'Sin ventanas de varios días aún; días sueltos con más coincidencia:':'Todavía no hay ventanas ni días suficientes.',
      sourceView:'solutions'
    };
  }

  if(typeof DecisionModel!=='undefined'){
    try{
      const st=DecisionModel.studies(schema,respuestas,respondentes).find(x=>x.qid===q.id);
      const opts=(st?.options||[]).filter(o=>o.count&&o.mean!=null).sort((a,b)=>b.sum-a.sum);
      const hasTie=opts.length>1&&opts[0].sum===opts[1].sum;
      const items=opts.slice(0,3).map((o,idx)=>{
        const key=decisionOptionKeyForStudyItem(q,o);
        return {
          value:{option:key},
          key,
          label:o.label,
          meta:st.prob?`${Math.round(o.mean*100)}% prob.`:st.points?`${o.sum} pts`:`${o.sum} votos`,
          isLeader:idx===0&&!hasTie,
          isTie:hasTie&&o.sum===opts[0].sum
        };
      });
      return {
        kind:'options',
        items,
        emptyNote:items.length?'':'Todavía no hay votos suficientes.',
        sourceView:'analysis'
      };
    }catch(_e){}
  }
  return {kind:'none',items:[],emptyNote:'',sourceView:'analysis'};
}

function updateDecisionBadges(){
  const prog=decisionProgress();
  const text=prog.total?`${prog.decided}/${prog.total}`:'0';
  ['count-decisions-top','count-decisions'].forEach(id=>{
    const el=$(id);
    if(!el)return;
    el.textContent=text;
    el.classList.toggle('has-decisions',prog.decided>0);
  });
}

function renderDecisionStrip(){
  const strip=$('trip-decision-strip');
  if(!strip)return;
  const prog=decisionProgress();
  const decidedItems=prog.items.filter(it=>!!it.record);
  if(!user||!decisionAvailable||!decidedItems.length||activeMode==='decisions'){
    strip.hidden=true;
    strip.replaceChildren();
    return;
  }
  strip.hidden=false;
  strip.replaceChildren();

  const label=document.createElement('span');
  label.className='mt-decision-strip-title';
  label.innerHTML=`<i class="fa-solid fa-circle-check" aria-hidden="true"></i> Acordado (${prog.decided}/${prog.total})`;
  strip.append(label);

  const pills=document.createElement('div');
  pills.className='mt-decision-strip-pills';
  for(const it of decidedItems){
    const pill=document.createElement('button');
    pill.type='button';
    pill.className='mt-decision-pill';
    pill.title=`${it.q.label}: ${formatDecisionValue(it.q,it.record.value)}`;
    const icon=document.createElement('i');
    icon.className=`fa-solid ${decisionRoleIcon(it.q)}`;
    icon.setAttribute('aria-hidden','true');
    const role=document.createElement('b');
    role.textContent=decisionShortRoleLabel(it.q,it.record.label)+':';
    const val=document.createElement('span');
    val.textContent=formatDecisionValue(it.q,it.record.value);
    pill.append(icon,role,val);
    pill.onclick=()=>openDecisionsFor(it.qid);
    pills.append(pill);
  }
  strip.append(pills);

  const act=document.createElement('button');
  act.type='button';
  act.className='mt-decision-strip-link';
  act.textContent=decisionOrganizer()?'Gestionar →':'Ver todas →';
  act.onclick=()=>{if(typeof switchMode==='function')switchMode('decisions');};
  strip.append(act);
}

function syncSurveyDecisionBanners(){
  const container=$('questions-container');
  if(!container)return;
  const map=decisionesActuales();
  [...container.querySelectorAll(':scope > .card[data-qid]')].forEach(card=>{
    const qid=card.dataset.qid;
    const rec=Object.hasOwn(map,qid)?map[qid]:null;
    const old=card.querySelector('.mt-q-decided-banner');
    if(!rec){
      card.classList.remove('has-decision');
      if(old)old.remove();
      return;
    }
    const q=schema.find(x=>x.id===qid)||null;
    const valText=formatDecisionValue(q,rec.value);
    card.classList.add('has-decision');
    const banner=old||document.createElement('div');
    banner.className='mt-q-decided-banner';
    banner.replaceChildren();
    const info=document.createElement('div');
    info.className='mt-q-decided-text';
    const ic=document.createElement('i');
    ic.className='fa-solid fa-circle-check';
    ic.setAttribute('aria-hidden','true');
    const strong=document.createElement('strong');
    strong.textContent='Acordado: '+valText;
    const sub=document.createElement('span');
    sub.textContent='Tus respuestas originales se conservan.';
    info.append(ic,strong,sub);
    const btn=document.createElement('button');
    btn.type='button';
    btn.className='mt-q-decided-link';
    btn.textContent='Ver decisiones →';
    btn.onclick=()=>openDecisionsFor(qid);
    banner.append(info,btn);
    if(!old){
      const titleRow=card.querySelector('.card-title-row');
      if(titleRow&&titleRow.nextSibling)card.insertBefore(banner,titleRow.nextSibling);
      else card.prepend(banner);
    }
  });
}

async function saveTripDecisionsBatch(mutations){
  if(!user||!Array.isArray(mutations)||!mutations.length)return {ok:false,changed:0};
  let changed=0;
  try{
    for(const m of mutations){
      const r=await apiAuth({action:'set_decision',...user,qid:m.qid,value:m.value});
      if(r?.changed)changed++;
    }
    await refreshDecisiones(true);
    const isReopen=mutations.length===1&&mutations[0].value===null;
    if(changed>0){
      showStatus(isReopen?'Decisión reabierta. No se ha enviado ningún correo.':mutations.length>1?`${changed} acuerdos guardados y reflejados en todo el viaje.`:'Acuerdo guardado y reflejado en todo el viaje.','ok');
    }else{
      showStatus('Ese acuerdo ya estaba fijado con el mismo valor.','ok');
    }
    return {ok:true,changed};
  }catch(e){
    showStatus(e.message||'No se pudo guardar el acuerdo.','err');
    return {ok:false,changed};
  }
}

function saveTripDecision(qid,value){
  return saveTripDecisionsBatch([{qid,value}]);
}

function openDecisionsFor(qid){
  pendingFocusDecisionQid=qid||null;
  if(typeof switchMode==='function')switchMode('decisions');
}

function openQuestionInResults(qid){
  if(typeof ResultsWorkspace!=='undefined'){
    ResultsWorkspace.state.view='analysis';
    ResultsWorkspace.state.branch='';
    ResultsWorkspace.state.condition='';
    ResultsWorkspace.state.qid=qid||null;
  }
  if(typeof switchMode==='function')switchMode('consensus');
}

function openSolutionsView(){
  if(typeof ResultsWorkspace!=='undefined'){
    ResultsWorkspace.state.view='solutions';
    ResultsWorkspace.state.qid=null;
  }
  if(typeof switchMode==='function')switchMode('consensus');
}

function buildSolutionLockDrawer(sol,scope=null,{onClose=null}={}){
  const items=extractSolutionDecisionItems(sol,scope);
  const box=document.createElement('div');
  box.className='mt-sol-lock-drawer';

  const head=document.createElement('div');
  head.className='mt-sol-lock-head';
  head.innerHTML='<strong><i class="fa-solid fa-thumbtack" aria-hidden="true"></i> ¿Qué quieres fijar de esta solución?</strong><span>Las respuestas originales se conservan y no se envía ningún correo.</span>';
  box.append(head);

  if(!items.length){
    const empty=document.createElement('p');
    empty.className='mt-work-note';
    empty.textContent='Esta solución no tiene preguntas compatibles para fijar.';
    box.append(empty);
    return box;
  }

  const list=document.createElement('div');
  list.className='mt-sol-lock-list';
  const rows=items.map(it=>{
    const row=document.createElement('div');
    row.className='mt-sol-lock-item';

    const label=document.createElement('label');
    label.className='mt-sol-lock-check';
    const cb=document.createElement('input');
    cb.type='checkbox';
    cb.checked=!it.sameAsCurrent;
    const tag=document.createElement('b');
    tag.textContent=it.roleLabel;
    label.append(cb,tag);

    let chosen=it.value;
    const ctrlWrap=document.createElement('div');
    ctrlWrap.className='mt-sol-lock-val';
    const warn=document.createElement('small');
    warn.className='mt-sol-lock-conflict';

    const syncConflict=()=>{
      const same=!!it.current&&sameDecisionValue(it.current.value,chosen);
      if(same){
        warn.textContent='Ya fijado con este valor';
        warn.className='mt-sol-lock-same';
      }else if(it.current){
        warn.textContent=`Reemplazará: ${formatDecisionValue(it.q,it.current.value)}`;
        warn.className='mt-sol-lock-conflict';
      }else{
        warn.textContent='';
      }
    };

    if(Array.isArray(it.alternatives)&&it.alternatives.length>1){
      const sel=document.createElement('select');
      for(const alt of it.alternatives){
        const o=document.createElement('option');
        o.value=alt.key;
        o.textContent=alt.label;
        sel.append(o);
      }
      sel.value=String(it.value.option);
      sel.onchange=()=>{
        chosen={option:sel.value};
        cb.checked=true;
        syncConflict();
      };
      ctrlWrap.append(sel);
    }else{
      const txt=document.createElement('span');
      txt.textContent=it.display;
      ctrlWrap.append(txt);
    }
    syncConflict();
    if(warn.textContent)ctrlWrap.append(warn);
    row.append(label,ctrlWrap);
    list.append(row);
    return {it,cb,getValue:()=>chosen};
  });
  box.append(list);

  const actions=document.createElement('div');
  actions.className='mt-sol-lock-actions';
  const btnSave=document.createElement('button');
  btnSave.type='button';
  btnSave.className='btn-propose';
  btnSave.innerHTML='<i class="fa-solid fa-check" aria-hidden="true"></i> Confirmar y fijar';
  const btnCancel=document.createElement('button');
  btnCancel.type='button';
  btnCancel.className='btn-pc';
  btnCancel.textContent='Cancelar';
  btnCancel.onclick=()=>{
    box.remove();
    if(typeof onClose==='function')onClose();
  };
  btnSave.onclick=async()=>{
    const mutations=[];
    for(const r of rows){
      if(!r.cb.checked)continue;
      const val=r.getValue();
      if(r.it.current&&sameDecisionValue(r.it.current.value,val))continue;
      mutations.push({qid:r.it.qid,value:val});
    }
    if(!mutations.length){
      showStatus('Selecciona algún cambio nuevo para fijar.','err');
      return;
    }
    for(const el of box.querySelectorAll('button,input,select'))el.disabled=true;
    const res=await saveTripDecisionsBatch(mutations);
    if(res.ok&&typeof onClose==='function')onClose();
    else for(const el of box.querySelectorAll('button,input,select'))el.disabled=false;
  };
  actions.append(btnSave,btnCancel);
  box.append(actions);
  return box;
}

async function refreshDecisiones(force=false){
  const key=decisionKey(),host=$('decisiones-card');
  if(!key){
    if(host){host.hidden=true;host.replaceChildren();}
    updateDecisionBadges();
    renderDecisionStrip();
    syncSurveyDecisionBanners();
    return;
  }
  if(decisionOwner!==key){
    decisionOwner=key;decisionMap={};decisionAvailable=false;decisionBusy=false;decisionRenderSig='';decisionErrorUntil=0;decisionStale=false;
    if(host){host.hidden=true;host.replaceChildren();}
    updateDecisionBadges();
    renderDecisionStrip();
    syncSurveyDecisionBanners();
  }
  if((decisionBusy||Date.now()<decisionErrorUntil)&&!force)return;
  decisionBusy=true;
  const version=++decisionReadVersion;
  try{
    const data=await apiAuth({action:'get_decisions',...user});
    if(key!==decisionKey()||version!==decisionReadVersion)return;
    const changed=JSON.stringify(decisionMap)!==JSON.stringify(data)||!decisionAvailable;
    decisionMap=data||{};decisionAvailable=true;decisionStale=false;decisionErrorUntil=0;
    updateDecisionBadges();
    renderDecisionStrip();
    renderDecisiones(changed);
    syncSurveyDecisionBanners();
    if(changed){
      if(activeMode==='consensus'&&typeof renderResultados==='function')renderResultados();
      if(activeMode==='debate'&&typeof renderDebate==='function')renderDebate();
    }
  }catch(e){
    if(key!==decisionKey()||version!==decisionReadVersion)return;
    decisionStale=decisionAvailable;decisionErrorUntil=Date.now()+60000;
    updateDecisionBadges();
    renderDecisionStrip();
    renderDecisiones(false);
  }finally{
    if(version===decisionReadVersion)decisionBusy=false;
  }
}

function decisionEmailDraft(q,v,reopen){
  const body=`Viaje: ${encuestaTitulo}\n${reopen?'Decisión reabierta':'Decisión acordada'}: ${q.label}\n${decisionText(v,q)}\nConsulta el viaje #${user.eid} en Metatio.`;
  return {subject:`Metatio · ${reopen?'Decisión reabierta':'Decisión acordada'} · ${encuestaTitulo}`,body};
}

function certificadoPuntos(q){
 if(!q||q.tipo!=='voto-ponderado'||DecisionModel.conditions(q,schema).length)return null;
 const ops=[...new Set((q.opciones||[]).map(o=>Esquema.optVal(q,o)))];if(ops.length<2)return null;
 const scores=new Map(ops.map(k=>[k,0])),voters=new Set();
 const dir=censusDirectory(),cfg=censusCurrent();
 for(const row of respuestas){const name=String(row.nombre||'').toLowerCase();if(voters.has(name)||!dir.some(p=>p.account?.toLowerCase()===name))continue;
 const raw=Esquema.rawAnswer(row.answers,q);if(raw==null||typeof raw!=='object')continue;
 const vote=Esquema.normPond(raw);if(!ops.some(k=>Object.hasOwn(vote,k)&&[-1,1,3].includes(vote[k])))continue;
 voters.add(name);for(const k of ops)if(Object.hasOwn(vote,k)&&[-1,1,3].includes(vote[k]))scores.set(k,scores.get(k)+vote[k]);}
 const pending=Math.max(0,CensusModel.count(cfg,dir)-voters.size),sorted=ops.slice().sort((a,b)=>scores.get(b)-scores.get(a)),gap=scores.get(sorted[0])-scores.get(sorted[1]);
 return {pending,gap,stable:!!cfg?.closed&&gap>4*pending,provisional:!cfg?.closed,margin:gap-4*pending,winner:sorted[0],voters:voters.size};
}

function stabilityElement(q,compact=false){
 const c=certificadoPuntos(q);if(!c||!c.voters||(compact&&!c.stable))return null;
 const state=c.stable?'stable':c.provisional?'provisional':'pending';
 const status=c.stable?'Estable en puntos':c.provisional?'Censo sin confirmar':'Resultado abierto';
 const glyph=c.stable?'fa-circle-check':c.provisional?'fa-users':'fa-hourglass-half';
 const chip=document.createElement('span');chip.className='mt-stability-chip '+state;
 const icon=document.createElement('i');icon.className='fa-solid '+glyph;icon.setAttribute('aria-hidden','true');chip.append(icon,document.createTextNode(status));
 if(compact){chip.title='Los votos pendientes no pueden cambiar el ganador en puntos si los votos y las opciones actuales permanecen fijos.';return chip;}
 const el=document.createElement('details');el.className='mt-stability-detail';
 const summary=document.createElement('summary');summary.append(chip);const arrow=document.createElement('i');arrow.className='fa-solid fa-chevron-down mt-stability-chevron';arrow.setAttribute('aria-hidden','true');summary.append(arrow);el.append(summary);
 const grid=document.createElement('div');grid.className='mt-stability-metrics';
 for(const [name,value] of [['Votantes',c.voters],['Pendientes previstos',c.pending],['Ventaja en puntos',c.gap],['Variación máxima',4*c.pending]]){const box=document.createElement('div'),num=document.createElement('strong'),label=document.createElement('small');num.textContent=value;label.textContent=name;box.append(num,label);grid.append(box);}el.append(grid);
 const note=document.createElement('p');note.className='mt-stability-note';note.textContent=(c.provisional?'Confirma el censo para poder certificar. ':'')+'Solo puntos brutos, con votos y opciones fijos. No certifica vetos, ajustes ni factibilidad.';el.append(note);return el;
}

function renderDecisiones(forceDraw=false){
  const host=$('decisiones-card');
  if(!host||decisionOwner!==decisionKey())return;
  const org=decisionOrganizer();
  const qs=schema.filter(decisionSupported);
  const sig=JSON.stringify([
    decisionAvailable,decisionStale,org,
    qs.map(q=>[q.id,q.label,q.tipo,q.opciones]),
    decisionMap,
    respuestas.map(r=>[r.nombre,r.answers]),
    respondentes.map(r=>r.nombre),
    pendingFocusDecisionQid
  ]);
  if(!forceDraw&&sig===decisionRenderSig)return;
  if(!forceDraw&&decisionAvailable&&!decisionStale&&host.dataset.owner===decisionOwner){
    const activeInForm=host.contains(document.activeElement)&&document.activeElement?.matches('input,select');
    const hasInlineDrawer=!!host.querySelector('.mt-decision-inline-confirm,.mt-sol-lock-drawer');
    if(activeInForm||hasInlineDrawer)return;
  }
  decisionRenderSig=sig;
  host.dataset.owner=decisionOwner;
  host.replaceChildren();
  host.hidden=false;

  const prog=decisionProgress();

  // Hub header
  const head=document.createElement('div');
  head.className='mt-decision-hub-head';
  const titleWrap=document.createElement('div');
  titleWrap.className='mt-decision-hub-title';
  const title=document.createElement('div');
  title.className='card-title';
  title.innerHTML='<span class="num"><i class="fa-solid fa-list-check" aria-hidden="true"></i></span> Decisiones del viaje';
  const counter=document.createElement('span');
  counter.className='mt-decision-progress-pill'+(prog.decided===prog.total&&prog.total>0?' complete':'');
  counter.textContent=prog.total?`${prog.decided} de ${prog.total} acordadas`:'Sin preguntas cerrables';
  titleWrap.append(title,counter);

  const navBtns=document.createElement('div');
  navBtns.className='mt-decision-hub-links';
  const btnSol=document.createElement('button');
  btnSol.type='button';btnSol.className='btn-pc';
  btnSol.innerHTML='<i class="fa-solid fa-diagram-project" aria-hidden="true"></i> Ver Soluciones';
  btnSol.onclick=()=>openSolutionsView();
  const btnRes=document.createElement('button');
  btnRes.type='button';btnRes.className='btn-pc';
  btnRes.innerHTML='<i class="fa-solid fa-square-poll-vertical" aria-hidden="true"></i> Ver Resumen';
  btnRes.onclick=()=>{
    if(typeof ResultsWorkspace!=='undefined'){ResultsWorkspace.state.view='summary';ResultsWorkspace.state.qid=null;}
    if(typeof switchMode==='function')switchMode('consensus');
  };
  navBtns.append(btnSol,btnRes);
  head.append(titleWrap,navBtns);
  host.append(head);

  if(prog.total>0){
    const bar=document.createElement('div');
    bar.className='mt-decision-progress-bar';
    bar.innerHTML=`<b style="width:${Math.round(100*prog.decided/prog.total)}%"></b>`;
    host.append(bar);
  }

  const note=document.createElement('p');
  note.className='participants-note';
  note.textContent=decisionAvailable
    ?'Las decisiones se sugieren directamente a partir de las soluciones y votaciones actuales. Fechas, plan y alojamiento acordados condicionan el cálculo en Soluciones; tus respuestas originales siempre se conservan.'
    :'No se han podido consultar los acuerdos. Pulsa Actualizar; no se pueden guardar acuerdos hasta recuperar la conexión.';
  host.append(note);

  if(!org&&decisionAvailable){
    const read=document.createElement('p');
    read.className='mt-work-note';
    read.textContent='Solo el organizador puede fijar o reabrir acuerdos. Aquí puedes consultar lo que ya está decidido y lo que lidera cada votación.';
    host.append(read);
  }
  if(!decisionAvailable||decisionStale){
    const retryRow=document.createElement('div');
    retryRow.style.cssText='display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:8px 0';
    const retry=document.createElement('button');
    retry.type='button';retry.className='btn-pc';retry.textContent='Actualizar';
    retry.onclick=()=>refreshDecisiones(true);
    retryRow.append(retry);
    if(decisionStale){
      const warn=document.createElement('span');
      warn.className='mt-work-note';
      warn.textContent='No se pudo actualizar: se muestran los últimos acuerdos recibidos.';
      retryRow.append(warn);
    }
    host.append(retryRow);
  }
  if(!decisionAvailable)return;

  // Quick lock from top feasible solution (organizer only)
  if(org&&!decisionStale&&typeof ResultsWorkspace!=='undefined'&&typeof ResultsWorkspace.scopes==='function'){
    const allScopes=ResultsWorkspace.scopes();
    const primaryScope=allScopes.find(s=>s.id==='joint')||allScopes.find(s=>s.id==='legacy')||allScopes[0];
    if(primaryScope){
      try{
        const calc=ResultsWorkspace.calculate(primaryScope);
        const topSol=calc?.soluciones?.[0];
        if(topSol){
          const solItems=extractSolutionDecisionItems(topSol,primaryScope);
          const hasPendingItem=solItems.some(it=>!it.sameAsCurrent);
          if(solItems.length&&hasPendingItem){
            const qBox=document.createElement('div');
            qBox.className='mt-decision-quick-sol';
            const qHead=document.createElement('div');
            qHead.className='mt-decision-quick-head';
            const info=document.createElement('div');
            const summaryBits=solItems.map(it=>`<b>${esc(it.roleLabel)}:</b> ${esc(it.display)}`).join(' · ');
            info.innerHTML=`<span class="mt-sol-rank-badge best"><i class="fa-solid fa-trophy" aria-hidden="true"></i> Mejor solución propuesta</span><div class="mt-decision-quick-line">${summaryBits} · <small>${topSol.N} pers.</small></div>`;
            const actBtn=document.createElement('button');
            actBtn.type='button';
            actBtn.className='btn-propose';
            actBtn.innerHTML='<i class="fa-solid fa-thumbtack" aria-hidden="true"></i> Fijar desde esta solución';
            const drawerSlot=document.createElement('div');
            actBtn.onclick=()=>{
              if(drawerSlot.childElementCount){drawerSlot.replaceChildren();return;}
              drawerSlot.append(buildSolutionLockDrawer(topSol,primaryScope,{onClose:()=>drawerSlot.replaceChildren()}));
            };
            qHead.append(info,actBtn);
            qBox.append(qHead,drawerSlot);
            host.append(qBox);
          }
        }
      }catch(_e){}
    }
  }

  const decidedList=prog.items.filter(it=>!!it.record);
  const pendingList=prog.items.filter(it=>!it.record);

  const renderGroup=(headingText,list,isDecidedGroup)=>{
    if(!list.length)return;
    const sec=document.createElement('div');
    sec.className='mt-decision-group';
    const h=document.createElement('h3');
    h.className='mt-decision-group-title';
    h.textContent=headingText;
    sec.append(h);

    for(const item of list){
      const q=item.q,record=item.record;
      const card=document.createElement('div');
      card.className='mt-decision-card '+(isDecidedGroup?'is-decided':'is-pending');
      card.dataset.qid=item.qid;

      const cardHead=document.createElement('div');
      cardHead.className='mt-decision-card-head';
      const titleArea=document.createElement('div');
      titleArea.className='mt-decision-card-title';
      const ic=document.createElement('i');
      ic.className=`fa-solid ${decisionRoleIcon(q)} mt-decision-role-icon`;
      ic.setAttribute('aria-hidden','true');
      const lab=document.createElement('strong');
      lab.textContent=q.label;
      titleArea.append(ic,lab);

      const badges=document.createElement('div');
      badges.className='mt-decision-badges';
      const statePill=document.createElement('span');
      statePill.className='mt-decision-state-pill '+(isDecidedGroup?'decided':'pending');
      statePill.innerHTML=isDecidedGroup?'<i class="fa-solid fa-circle-check" aria-hidden="true"></i> Acordado':'Pendiente';
      badges.append(statePill);
      if(!item.missing&&isEngineConstrainedQuestion(q)){
        const eng=document.createElement('span');
        eng.className='mt-decision-engine-tag';
        eng.title='Al fijar esta pregunta, Soluciones filtra las propuestas compatibles con ella.';
        eng.innerHTML='<i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> Aplica a Soluciones';
        badges.append(eng);
      }
      if(!item.missing){
        const cert=stabilityElement(q,true);
        if(cert)badges.append(cert);
      }
      cardHead.append(titleArea,badges);
      card.append(cardHead);

      const confirmSlot=document.createElement('div');
      confirmSlot.className='mt-decision-confirm-slot';

      const askInlineConfirm=(promptText,newValue)=>{
        confirmSlot.replaceChildren();
        const bar=document.createElement('div');
        bar.className='mt-decision-inline-confirm';
        const msg=document.createElement('span');
        msg.textContent=promptText;
        const btns=document.createElement('div');
        btns.className='mt-decision-inline-btns';
        const okBtn=document.createElement('button');
        okBtn.type='button';
        okBtn.className=newValue===null?'btn-pc':'btn-propose';
        okBtn.textContent=newValue===null?'Confirmar reapertura':'Confirmar y fijar';
        const cancelBtn=document.createElement('button');
        cancelBtn.type='button';
        cancelBtn.className='btn-pc';
        cancelBtn.textContent='Cancelar';
        cancelBtn.onclick=()=>confirmSlot.replaceChildren();
        okBtn.onclick=async()=>{
          for(const el of card.querySelectorAll('button,input,select'))el.disabled=true;
          const res=await saveTripDecision(item.qid,newValue);
          if(!res.ok)for(const el of card.querySelectorAll('button,input,select'))el.disabled=false;
        };
        btns.append(okBtn,cancelBtn);
        bar.append(msg,btns);
        confirmSlot.append(bar);
      };

      if(isDecidedGroup){
        const valRow=document.createElement('div');
        valRow.className='mt-decision-decided-value';
        valRow.textContent=formatDecisionValue(q,record.value)+(item.missing?' · pregunta ya no disponible':'');
        card.append(valRow);

        const acts=document.createElement('div');
        acts.className='mt-decision-card-actions';
        if(!item.missing){
          const resBtn=document.createElement('button');
          resBtn.type='button';resBtn.className='btn-pc';
          resBtn.innerHTML='<i class="fa-solid fa-chart-column" aria-hidden="true"></i> Ver resultados';
          resBtn.onclick=()=>openQuestionInResults(item.qid);
          acts.append(resBtn);
        }
        if(org&&!decisionStale){
          const mailBtn=document.createElement('button');
          mailBtn.type='button';mailBtn.className='btn-pc';
          mailBtn.innerHTML='<i class="fa-solid fa-envelope" aria-hidden="true"></i> Borrador correo';
          mailBtn.onclick=()=>{const d=decisionEmailDraft(q,record.value,false);location.href='mailto:?subject='+encodeURIComponent(d.subject)+'&body='+encodeURIComponent(d.body);};
          const reopenBtn=document.createElement('button');
          reopenBtn.type='button';reopenBtn.className='btn-pc';
          reopenBtn.innerHTML='<i class="fa-solid fa-rotate-left" aria-hidden="true"></i> Reabrir';
          reopenBtn.onclick=()=>askInlineConfirm('¿Reabrir esta decisión para volver a votarla o cambiarla?',null);
          acts.append(mailBtn,reopenBtn);
        }
        card.append(acts,confirmSlot);
      }else{
        // Pending question: live group context + suggestions
        const sug=getDecisionSuggestions(q);
        const sugWrap=document.createElement('div');
        sugWrap.className='mt-decision-suggestions';

        let fillControls=null;

        if(sug.items.length){
          const sugHead=document.createElement('div');
          sugHead.className='mt-decision-sug-head';
          sugHead.innerHTML=`<span><i class="fa-solid fa-sparkles" aria-hidden="true"></i> ${q.tipo==='disponibilidad'?'Propuestas del motor según disponibilidad':'Opciones más apoyadas del grupo'}</span>`;
          const jump=document.createElement('button');
          jump.type='button';jump.className='mt-decision-jump-link';
          jump.textContent=sug.sourceView==='solutions'?'Ver en Soluciones →':'Ver votos →';
          jump.onclick=()=>sug.sourceView==='solutions'?openSolutionsView():openQuestionInResults(item.qid);
          sugHead.append(jump);
          sugWrap.append(sugHead);

          if(sug.emptyNote){
            const n=document.createElement('p');n.className='mt-work-note';n.textContent=sug.emptyNote;sugWrap.append(n);
          }

          const chips=document.createElement('div');
          chips.className='mt-suggestion-chips';
          for(const s of sug.items){
            const chip=document.createElement(org&&!decisionStale?'button':'div');
            if(chip.tagName==='BUTTON')chip.type='button';
            chip.className='mt-suggestion-chip'+(s.isLeader?' is-leader':'');
            chip.innerHTML=`${s.isLeader?'<i class="fa-solid fa-trophy" aria-hidden="true"></i>':s.isTie?'<i class="fa-solid fa-scale-balanced" aria-hidden="true"></i>':''}<span class="mt-sug-label">${esc(s.label)}</span><small>${esc(s.meta)}</small>`;
            if(org&&!decisionStale){
              chip.title='Pulsa para seleccionar y fijar esta propuesta';
              chip.onclick=()=>{
                if(typeof fillControls==='function')fillControls(s.value);
                askInlineConfirm(`¿Fijar «${s.label}» para todo el grupo?`,s.value);
              };
            }
            chips.append(chip);
          }
          sugWrap.append(chips);
        }else{
          const emptyRow=document.createElement('div');
          emptyRow.className='mt-decision-sug-head';
          const txt=document.createElement('span');
          txt.textContent=sug.emptyNote||'Todavía no hay suficientes respuestas en esta pregunta.';
          const jump=document.createElement('button');
          jump.type='button';jump.className='mt-decision-jump-link';
          jump.textContent='Ver detalle →';
          jump.onclick=()=>openQuestionInResults(item.qid);
          emptyRow.append(txt,jump);
          sugWrap.append(emptyRow);
        }
        card.append(sugWrap);

        if(org&&!item.missing&&!decisionStale){
          const manualRow=document.createElement('div');
          manualRow.className='mt-decision-row';
          let get;
          if(q.tipo==='disponibilidad'){
            const a=document.createElement('input'),b=document.createElement('input');
            a.type=b.type='date';
            a.setAttribute('aria-label','Fecha inicial');
            b.setAttribute('aria-label','Fecha final');
            manualRow.append(a,b);
            fillControls=v=>{if(v?.desde)a.value=v.desde;if(v?.hasta)b.value=v.hasta;};
            get=()=>a.value&&b.value&&a.value<=b.value?{desde:a.value,hasta:b.value}:null;
          }else{
            const sel=document.createElement('select'),initial=document.createElement('option');
            initial.value='';initial.textContent='Elegir opción manualmente…';sel.append(initial);
            for(const op of q.opciones){
              const o=document.createElement('option'),v=Esquema.normalizeOption(q,op);
              o.value=v.key;o.textContent=v.label;sel.append(o);
            }
            sel.setAttribute('aria-label',q.label);
            const field=document.createElement('div');
            field.className='mt-decision-select';
            const glyph=document.createElement('i');
            glyph.className='fa-solid fa-list-check';glyph.setAttribute('aria-hidden','true');
            const chevron=document.createElement('i');
            chevron.className='fa-solid fa-chevron-down';chevron.setAttribute('aria-hidden','true');
            field.append(glyph,sel,chevron);
            manualRow.append(field);
            fillControls=v=>{if(v?.option!=null)sel.value=String(v.option);};
            get=()=>sel.value?{option:sel.value}:null;
          }
          const lockBtn=document.createElement('button');
          lockBtn.type='button';lockBtn.className='btn-pc';
          lockBtn.innerHTML='<i class="fa-solid fa-thumbtack" aria-hidden="true"></i> Fijar';
          lockBtn.onclick=()=>{
            const v=get();
            if(!v){showStatus('Elige un valor válido antes de fijar.','err');return;}
            askInlineConfirm(`¿Fijar «${formatDecisionValue(q,v)}» para todo el grupo?`,v);
          };
          manualRow.append(lockBtn);
          card.append(manualRow);
        }
        card.append(confirmSlot);
      }

      if(pendingFocusDecisionQid&&pendingFocusDecisionQid===item.qid){
        pendingFocusDecisionQid=null;
        requestAnimationFrame(()=>{
          card.scrollIntoView({behavior:'smooth',block:'center'});
          card.classList.add('is-highlighted');
          setTimeout(()=>card.classList.remove('is-highlighted'),2000);
        });
      }
      sec.append(card);
    }
    host.append(sec);
  };

  renderGroup(`Pendiente de acordar (${pendingList.length})`,pendingList,false);
  renderGroup(`Acuerdos cerrados (${decidedList.length})`,decidedList,true);

  if(!prog.items.length){
    const p=document.createElement('p');
    p.className='mt-work-note';
    p.textContent='Todavía no hay preguntas compatibles para fijar decisiones en este viaje.';
    host.append(p);
  }
}
