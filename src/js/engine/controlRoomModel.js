/* Pure Control Room projection, discrepancy resolution, logistics & economics. Zero DOM, zero network. */
(function (root) {
  const E = root.Esquema;

  function normStr(x) {
    return String(x ?? '').trim().toLowerCase();
  }

  function cloneJson(v) {
    if (v == null || typeof v !== 'object') return v;
    try { return JSON.parse(JSON.stringify(v)); } catch (_) { return v; }
  }

  function stableValue(v) {
    if (v == null) return null;
    if (Array.isArray(v)) {
      return v.map(stableValue).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    }
    if (typeof v === 'object') {
      const out = {};
      for (const k of Object.keys(v).sort()) {
        const sv = stableValue(v[k]);
        if (sv !== undefined) out[k] = sv;
      }
      return out;
    }
    return v;
  }

  function isEmptyAnswer(q, val) {
    if (val == null) return true;
    if (typeof val === 'string') return !val.trim();
    if (Array.isArray(val)) return val.length === 0;
    if (typeof val === 'object') {
      if (q?.tipo === 'disponibilidad') return !val.noSe && (!Array.isArray(val.rangos) || val.rangos.length === 0);
      if (q?.tipo === 'horarios') return !val.noSe && (!Array.isArray(val.disponibilidades) || val.disponibilidades.length === 0);
      if (q?.tipo === 'slider') return val.value == null && val.ideal == null && val.max == null;
      if (q?.tipo === 'radio') return !val.estado;
      return Object.keys(val).length === 0;
    }
    return false;
  }

  function valuesDiffer(q, directVal, delegatedVal) {
    if (isEmptyAnswer(q, directVal) || isEmptyAnswer(q, delegatedVal)) return false;
    return JSON.stringify(stableValue(directVal)) !== JSON.stringify(stableValue(delegatedVal));
  }

  function indexProfiles(profiles) {
    const map = new Map();
    for (const p of (profiles || [])) {
      if (p && p.traveler_key) map.set(String(p.traveler_key), p);
    }
    return map;
  }

  function indexDelegated(delegated) {
    const map = new Map();
    for (const d of (delegated || [])) {
      if (!d || !d.traveler_key || !d.qid) continue;
      map.set(`${d.traveler_key}||${d.qid}`, d);
    }
    return map;
  }

  function canonicalTravelerList(censusDir, respondentes, respuestas, profiles) {
    const profMap = indexProfiles(profiles);
    const respByLc = new Map();
    for (const r of (respuestas || [])) {
      if (r?.nombre) respByLc.set(normStr(r.nombre), r);
    }
    const regByLc = new Map();
    for (const r of (respondentes || [])) {
      if (r?.nombre) regByLc.set(normStr(r.nombre), r);
    }

    const list = [];
    const seenKeys = new Set();
    const seenAccounts = new Set();

    for (const c of (censusDir || [])) {
      const key = c.key;
      if (!key || seenKeys.has(key)) continue;
      seenKeys.add(key);
      if (c.account) seenAccounts.add(normStr(c.account));
      const directRow = c.account ? (respByLc.get(normStr(c.account)) || null) : null;
      const regRow = c.account ? (regByLc.get(normStr(c.account)) || null) : null;
      const prof = profMap.get(key) || (c.account ? profMap.get(c.account) : null) || null;
      list.push({
        key,
        label: c.label || c.account || key,
        account: c.account || null,
        censusId: c.id || null,
        hasAccount: !!c.account,
        organizer: !!regRow?.organizer,
        hasDirectResponse: !!directRow,
        directRow,
        regRow,
        profile: prof ? { ...prof } : {
          traveler_key: key,
          attendance: 'unknown',
          attendance_source: 'unknown',
          budget_source: 'unknown',
          transport_role: '',
        },
      });
    }

    // Any registered user missing from censusDir or orphan profile key
    for (const r of (respondentes || [])) {
      const lc = normStr(r?.nombre);
      if (!lc || seenAccounts.has(lc) || seenKeys.has(r.nombre)) continue;
      seenKeys.add(r.nombre);
      seenAccounts.add(lc);
      const directRow = respByLc.get(lc) || null;
      const prof = profMap.get(r.nombre) || null;
      list.push({
        key: r.nombre,
        label: r.nombre,
        account: r.nombre,
        censusId: null,
        hasAccount: true,
        organizer: !!r.organizer,
        hasDirectResponse: !!directRow,
        directRow,
        regRow: r,
        profile: prof ? { ...prof } : {
          traveler_key: r.nombre,
          attendance: 'unknown',
          attendance_source: 'unknown',
          budget_source: 'unknown',
          transport_role: '',
        },
      });
    }

    return list.sort((a, b) => a.label.localeCompare(b.label, 'es'));
  }

  function findDelegatedRecord(delMap, traveler, qid) {
    return delMap.get(`${traveler.key}||${qid}`)
      || (traveler.account ? delMap.get(`${traveler.account}||${qid}`) : null)
      || null;
  }

  function probFromProfile(traveler) {
    if (traveler.regRow && traveler.regRow.prob_asistencia != null) {
      return Number(traveler.regRow.prob_asistencia);
    }
    switch (traveler.profile?.attendance) {
      case 'confirmed': return 100;
      case 'likely': return 80;
      case 'unsure': return 50;
      case 'declined': return 0;
      default: return 80;
    }
  }

  function buildEffectiveDataset({
    schema = [],
    respuestas = [],
    respondentes = [],
    censusDir = [],
    controlRoom = {},
    scopeMode = 'direct_only',
    excludeKeys = [],
  } = {}) {
    const exclude = new Set((excludeKeys || []).map(String));
    const profiles = controlRoom?.profiles || [];
    const delegated = controlRoom?.delegated || [];
    const travelers = canonicalTravelerList(censusDir, respondentes, respuestas, profiles);
    const delMap = indexDelegated(delegated);
    const discrepancies = [];

    let directCount = 0;
    let communicatedUsed = 0;
    let estimatesUsed = 0;
    let excludedCount = 0;

    // Collect discrepancies regardless of scopeMode so alerts & matrix always surface them
    for (const t of travelers) {
      for (const q of (schema || [])) {
        if (!q || q.config?.esEncabezado || q.tipo === 'textarea') continue;
        const delRec = findDelegatedRecord(delMap, t, q.id);
        if (!delRec) continue;
        const directVal = t.directRow && E ? E.extractAnswer(t.directRow.answers, q) : (t.directRow?.answers?.values?.[q.id] ?? null);
        if (valuesDiffer(q, directVal, delRec.value)) {
          discrepancies.push({
            travelerKey: t.key,
            travelerLabel: t.label,
            qid: q.id,
            qLabel: q.label,
            directVal,
            delegatedVal: delRec.value,
            source: delRec.source || 'communicated',
            resolution: delRec.resolution || 'unresolved',
            author: delRec.author || '',
            updatedAt: delRec.updated_at || null,
          });
        }
      }
    }

    if (scopeMode === 'direct_only' && exclude.size === 0) {
      return {
        respuestas,
        respondentes,
        travelers,
        discrepancies,
        scopeMode,
        includesDelegated: false,
        includesEstimates: false,
        stats: { directCount: (respuestas || []).length, communicatedUsed: 0, estimatesUsed: 0, excludedCount: 0 },
      };
    }

    const allowCommunicated = scopeMode === 'with_communicated' || scopeMode === 'with_estimates';
    const allowEstimated = scopeMode === 'with_estimates';
    const outRespuestas = [];
    const outRespondentes = [];

    for (const t of travelers) {
      const isDeclined = scopeMode !== 'direct_only' && t.profile?.attendance === 'declined';
      if (exclude.has(t.key) || (t.account && exclude.has(t.account)) || isDeclined) {
        excludedCount++;
        continue;
      }

      const baseAns = t.directRow?.answers ? cloneJson(t.directRow.answers) : { timestamp: new Date().toISOString(), values: {} };
      if (!baseAns.values || typeof baseAns.values !== 'object') baseAns.values = {};
      let rowHasAnyAnswer = !!t.directRow;
      let usedDelegatedInRow = false;

      if (scopeMode !== 'direct_only') {
        for (const q of (schema || [])) {
          if (!q || q.config?.esEncabezado || q.tipo === 'textarea') continue;
          const delRec = findDelegatedRecord(delMap, t, q.id);
          if (!delRec) continue;
          const isEst = delRec.source === 'estimated';
          if ((isEst && !allowEstimated) || (!isEst && !allowCommunicated)) continue;

          const directVal = t.directRow && E ? E.extractAnswer(t.directRow.answers, q) : (baseAns.values[q.id] ?? null);
          const hasDirect = !isEmptyAnswer(q, directVal);
          const differs = hasDirect && valuesDiffer(q, directVal, delRec.value);
          const shouldApply = !hasDirect || (differs && delRec.resolution === 'prefer_delegated');
          if (!shouldApply) continue;

          baseAns.values[q.id] = cloneJson(delRec.value);
          rowHasAnyAnswer = true;
          usedDelegatedInRow = true;
          if (isEst) estimatesUsed++;
          else communicatedUsed++;
        }

        // Also inject budget_cap from profile if budget question is blank and allowed by source confidence
        const budgetQ = (schema || []).find(q => root.DecisionModel?.role(q) === 'presupuesto');
        if (budgetQ && t.profile?.budget_cap != null && t.profile.budget_cap !== '' && isEmptyAnswer(budgetQ, baseAns.values[budgetQ.id])) {
          const bConf = t.profile.budget_source === 'confirmed';
          if ((bConf && allowCommunicated) || (!bConf && allowEstimated)) {
            const cap = Number(t.profile.budget_cap);
            baseAns.values[budgetQ.id] = { ideal: cap, max: cap };
            rowHasAnyAnswer = true;
            usedDelegatedInRow = true;
            if (bConf) communicatedUsed++; else estimatesUsed++;
          }
        }
      }

      if (t.directRow) directCount++;
      // Keep canonical Census key (`@censo:<id>`) or account name so engine & census labels resolve cleanly
      const canonicalName = t.account || t.key;
      if (t.hasAccount || usedDelegatedInRow) {
        outRespondentes.push({
          nombre: canonicalName,
          organizer: t.organizer,
          prob_asistencia: probFromProfile(t),
          _travelerKey: t.key,
          _label: t.label,
        });
      }
      if (rowHasAnyAnswer) {
        outRespuestas.push({
          nombre: canonicalName,
          answers: baseAns,
          ts: t.directRow?.ts || new Date().toISOString(),
          _delegated: usedDelegatedInRow,
        });
      }
    }

    return {
      respuestas: outRespuestas,
      respondentes: outRespondentes,
      travelers,
      discrepancies,
      scopeMode,
      includesDelegated: communicatedUsed > 0 || estimatesUsed > 0,
      includesEstimates: estimatesUsed > 0,
      stats: { directCount, communicatedUsed, estimatesUsed, excludedCount },
    };
  }

  function vehicleMembers(vehicle) {
    const set = new Set();
    if (vehicle?.driver_key) set.add(String(vehicle.driver_key));
    for (const k of (vehicle?.passenger_keys || [])) {
      if (k) set.add(String(k));
    }
    return [...set];
  }

  function computeEconomics({ travelers = [], vehicles = [], ledger = [] } = {}) {
    const active = (ledger || []).filter(e => e && e.status !== 'voided' && !e.voided_at);
    const vehicleMap = new Map((vehicles || []).map(v => [String(v.id), v]));

    const attending = travelers.filter(t => t.profile?.attendance !== 'declined');
    const confirmed = travelers.filter(t => t.profile?.attendance === 'confirmed');
    const attendingKeys = attending.map(t => t.key);
    const confirmedKeys = confirmed.map(t => t.key);

    const acc = new Map();
    for (const t of travelers) {
      acc.set(t.key, {
        travelerKey: t.key,
        label: t.label,
        account: t.account,
        attendance: t.profile?.attendance || 'unknown',
        estimatedShare: 0,
        committedShare: 0,
        confirmedOnlyShare: 0,
        paidNet: 0,
        refunded: 0,
        directPaid: 0,
        overrideAmount: null,
        budgetCap: t.profile?.budget_cap != null ? Number(t.profile.budget_cap) : null,
        paymentsCount: 0,
      });
    }

    const resolveKey = raw => {
      if (!raw) return null;
      if (acc.has(raw)) return raw;
      const found = travelers.find(t => t.account && normStr(t.account) === normStr(raw));
      return found ? found.key : null;
    };

    const resolveTargets = (keysArr) => (keysArr || []).map(resolveKey).filter(Boolean);

    let totalEstimated = 0;
    let totalCommitted = 0;
    let totalPaidToProviders = 0;
    let organizerAdvanced = 0;
    let totalCollected = 0;
    const costItems = [];

    for (const e of active) {
      const amt = Number(e.amount) || 0;
      if (e.entry_type === 'cost_item') {
        totalEstimated += amt;
        if (e.status === 'committed' || e.status === 'paid') totalCommitted += amt;
        if (e.status === 'paid') totalPaidToProviders += amt;
        if (e.paid_by === 'organizer') organizerAdvanced += amt;

        let targets = [];
        let isPerPersonRate = false;
        if (e.split_mode === 'shared_attending') {
          targets = attendingKeys;
        } else if (e.split_mode === 'per_person_attending') {
          targets = attendingKeys;
          isPerPersonRate = true;
        } else if (e.split_mode === 'shared_selected') {
          targets = resolveTargets(e.target_keys);
        } else if (e.split_mode === 'per_person_selected') {
          targets = resolveTargets(e.target_keys);
          isPerPersonRate = true;
        } else if (e.split_mode === 'vehicle') {
          const veh = e.vehicle_id ? vehicleMap.get(String(e.vehicle_id)) : null;
          targets = veh ? resolveTargets(vehicleMembers(veh)) : [];
        } else if (e.split_mode === 'single_traveler') {
          const tk = resolveKey(e.traveler_key);
          targets = tk ? [tk] : [];
        }

        const uniqueTargets = [...new Set(targets)];
        const share = uniqueTargets.length ? (isPerPersonRate ? amt : amt / uniqueTargets.length) : 0;
        for (const tk of uniqueTargets) {
          const row = acc.get(tk);
          if (!row) continue;
          row.estimatedShare += share;
          if (e.status === 'committed' || e.status === 'paid') row.committedShare += share;
          if (e.paid_by === 'direct' && e.status === 'paid') row.directPaid += share;
        }

        // What if ONLY confirmed travelers end up attending?
        let confTargets = uniqueTargets.filter(tk => confirmedKeys.includes(tk));
        if (e.split_mode === 'shared_attending' || e.split_mode === 'per_person_attending') {
          confTargets = confirmedKeys;
        }
        const confShare = confTargets.length ? (isPerPersonRate ? amt : amt / confTargets.length) : 0;
        for (const tk of confTargets) {
          const row = acc.get(tk);
          if (row) row.confirmedOnlyShare += confShare;
        }

        costItems.push({
          ...e,
          amount: amt,
          participantsCount: uniqueTargets.length,
          perPersonAmount: share,
          confirmedPerPersonAmount: confShare,
          resolvedTargets: uniqueTargets,
        });
      } else if (e.entry_type === 'payment_received') {
        const tk = resolveKey(e.traveler_key);
        if (tk && acc.has(tk)) {
          const row = acc.get(tk);
          row.paidNet += amt;
          row.paymentsCount++;
          totalCollected += amt;
        }
      } else if (e.entry_type === 'refund') {
        const tk = resolveKey(e.traveler_key);
        if (tk && acc.has(tk)) {
          const row = acc.get(tk);
          row.paidNet -= amt;
          row.refunded += amt;
          row.paymentsCount++;
          totalCollected -= amt;
        }
      } else if (e.entry_type === 'organizer_advance') {
        organizerAdvanced += amt;
      } else if (e.entry_type === 'commitment_override') {
        const tk = resolveKey(e.traveler_key);
        if (tk && acc.has(tk)) acc.get(tk).overrideAmount = amt;
      }
    }

    const round2 = v => Math.round((v + Number.EPSILON) * 100) / 100;
    const byTraveler = [];
    let pendingToCollect = 0;

    for (const row of acc.values()) {
      const est = row.overrideAmount != null ? row.overrideAmount : row.estimatedShare;
      const com = row.committedShare;
      const net = row.paidNet + row.directPaid;
      const pendingEst = round2(est - net);
      const pendingCom = round2(com - net);
      const cap = row.budgetCap;
      if (pendingEst > 0) pendingToCollect += pendingEst;
      byTraveler.push({
        ...row,
        estimatedShare: round2(est),
        committedShare: round2(com),
        confirmedOnlyShare: round2(row.confirmedOnlyShare),
        paidNet: round2(net),
        pendingEstimated: pendingEst,
        pendingCommitted: pendingCom,
        overBudgetEstimated: cap != null && est > cap + 0.01,
        overBudgetConfirmedOnly: cap != null && row.attendance === 'confirmed' && row.confirmedOnlyShare > cap + 0.01,
        slackEstimated: cap != null ? round2(cap - est) : null,
      });
    }

    const totalPendingPayProviders = Math.max(0, round2(totalCommitted - organizerAdvanced));
    const organizerNetBalance = round2(totalCollected - organizerAdvanced);
    const perPersonAttending = attendingKeys.length
      ? round2(byTraveler.filter(r => attendingKeys.includes(r.travelerKey)).reduce((s, r) => s + r.estimatedShare, 0) / attendingKeys.length)
      : 0;
    const perPersonConfirmedOnly = confirmedKeys.length
      ? round2(byTraveler.filter(r => confirmedKeys.includes(r.travelerKey)).reduce((s, r) => s + r.confirmedOnlyShare, 0) / confirmedKeys.length)
      : 0;

    return {
      byTraveler,
      costItems,
      totals: {
        totalEstimated: round2(totalEstimated),
        totalCommitted: round2(totalCommitted),
        totalPaidToProviders: round2(totalPaidToProviders),
        organizerAdvanced: round2(organizerAdvanced),
        totalCollected: round2(totalCollected),
        organizerNetBalance,
        pendingToCollect: round2(pendingToCollect),
        pendingToPayProviders: totalPendingPayProviders,
        perPersonAttending,
        perPersonConfirmedOnly,
        attendingCount: attendingKeys.length,
        confirmedCount: confirmedKeys.length,
      },
    };
  }

  function computeAlerts({ travelers = [], effective = null, vehicles = [], economics = null } = {}) {
    const alerts = [];

    // 1. Discrepancies
    for (const d of (effective?.discrepancies || [])) {
      if (d.resolution === 'unresolved') {
        alerts.push({
          severity: 'warn',
          kind: 'discrepancy',
          title: `Discrepancia en ${d.travelerLabel}: ${d.qLabel}`,
          detail: 'La respuesta directa del participante difiere del dato registrado por el organizador.',
          targetTab: 'matrix',
          travelerKey: d.travelerKey,
          qid: d.qid,
        });
      }
    }

    // 2. Vehicle capacity & arrival clashes
    const assignedMap = new Map();
    let totalSeats = 0;
    for (const v of (vehicles || [])) {
      const pax = [...new Set((v.passenger_keys || []).filter(k => k && k !== v.driver_key))];
      const cap = Math.max(0, Number(v.seats_total || 0) - (v.driver_key ? 1 : 0));
      totalSeats += Number(v.seats_total || 0);
      if (pax.length > cap) {
        alerts.push({
          severity: 'err',
          kind: 'vehicle_overflow',
          title: `Sobrecupo en «${v.name}»`,
          detail: `Hay ${pax.length} pasajeros asignados para ${cap} plazas libres.`,
          targetTab: 'logistics',
        });
      }
      const driver = travelers.find(t => t.key === v.driver_key);
      for (const pk of pax) {
        if (assignedMap.has(pk)) {
          alerts.push({
            severity: 'warn',
            kind: 'double_vehicle',
            title: 'Viajero en dos vehículos',
            detail: `${travelers.find(t => t.key === pk)?.label || pk} aparece en más de un coche.`,
            targetTab: 'logistics',
          });
        }
        assignedMap.set(pk, v);
        const p = travelers.find(t => t.key === pk);
        if (driver?.profile?.arrival_at && p?.profile?.arrival_at && driver.profile.arrival_at < p.profile.arrival_at) {
          alerts.push({
            severity: 'info',
            kind: 'schedule_gap',
            title: `Revisa horario de «${v.name}»`,
            detail: `${p.label} llega más tarde (${p.profile.arrival_at}) que el conductor (${driver.profile.arrival_at}).`,
            targetTab: 'logistics',
          });
        }
      }
      if (v.driver_key) assignedMap.set(v.driver_key, v);
    }

    const needingRide = travelers.filter(t =>
      t.profile?.attendance !== 'declined' &&
      t.profile?.transport_role === 'passenger' &&
      !assignedMap.has(t.key)
    );
    if (needingRide.length) {
      alerts.push({
        severity: 'warn',
        kind: 'unassigned_passengers',
        title: `${needingRide.length} viajero(s) necesitan coche asignado`,
        detail: needingRide.map(t => t.label).join(', '),
        targetTab: 'logistics',
      });
    }

    // 3. Budget cap & pending payments
    for (const row of (economics?.byTraveler || [])) {
      if (row.overBudgetEstimated && row.attendance !== 'declined') {
        alerts.push({
          severity: 'err',
          kind: 'over_budget',
          title: `${row.label} supera su tope económico`,
          detail: `Cuota prevista ${row.estimatedShare} € frente a tope de ${row.budgetCap} €.`,
          targetTab: 'economics',
          travelerKey: row.travelerKey,
        });
      }
    }
    if ((economics?.totals?.pendingToCollect || 0) > 0) {
      alerts.push({
        severity: 'info',
        kind: 'pending_collection',
        title: `Pendiente de cobro: ${economics.totals.pendingToCollect.toLocaleString('es-ES')} €`,
        detail: 'Diferencia entre cuotas previstas y pagos registrados hasta ahora.',
        targetTab: 'economics',
      });
    }

    // 4. Attending travelers without dates/responses
    const pendingDates = travelers.filter(t =>
      t.profile?.attendance !== 'declined' && !t.hasDirectResponse && !t.profile?.arrival_at
    );
    if (pendingDates.length) {
      alerts.push({
        severity: 'info',
        kind: 'missing_info',
        title: `${pendingDates.length} viajero(s) sin respuesta ni horario`,
        detail: pendingDates.slice(0, 5).map(t => t.label).join(', ') + (pendingDates.length > 5 ? '…' : ''),
        targetTab: 'matrix',
      });
    }

    return alerts;
  }

  root.ControlRoomModel = {
    canonicalTravelerList,
    valuesDiffer,
    isEmptyAnswer,
    buildEffectiveDataset,
    computeEconomics,
    computeAlerts,
    vehicleMembers,
  };
})(typeof window !== 'undefined' ? window : globalThis);
