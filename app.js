/* Juhikaardi analüüs: kasutajaliides. Kõik andmed jäävad selle seadme brauserisse. */
(function () {
  'use strict';
  const C = window.TachoCore;
  const $ = (s) => document.querySelector(s);
  const main = $('#main');

  const state = {
    files: [],            // {id, name, bytes, parsed}
    cards: {},            // kaardivõti -> ühendatud mudel
    cur: null,
    tz: 'UTC', persist: true, tab: 'over', openDay: null, model: null, dayView: 'list', openEv: null, tol: false
  };

  /* ---------- seaded ---------- */
  function loadPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem('juhikaart.prefs') || '{}');
      if (p.tz) state.tz = p.tz;
      if (typeof p.persist === 'boolean') state.persist = p.persist;
      if (typeof p.tol === 'boolean') state.tol = p.tol;
    } catch (e) { /* ignoreeri */ }
  }
  function savePrefs() { try { localStorage.setItem('juhikaart.prefs', JSON.stringify({ tz: state.tz, persist: state.persist, tol: state.tol })); } catch (e) { /* ignoreeri */ } }
  const realTz = () => state.tz === 'local' ? (Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC') : state.tz;

  /* ---------- IndexedDB ---------- */
  const DB = {
    db: null,
    open() {
      if (this.db) return Promise.resolve(this.db);
      return new Promise((res, rej) => {
        let rq;
        try { rq = indexedDB.open('juhikaart', 1); } catch (e) { return rej(e); }
        rq.onupgradeneeded = () => rq.result.createObjectStore('files', { keyPath: 'id', autoIncrement: true });
        rq.onsuccess = () => { this.db = rq.result; res(this.db); };
        rq.onerror = () => rej(rq.error);
      });
    },
    async tx(mode, fn) {
      const db = await this.open();
      return new Promise((res, rej) => {
        const t = db.transaction('files', mode), st = t.objectStore('files');
        const r = fn(st);
        t.oncomplete = () => res(r && r.result);
        t.onerror = () => rej(t.error);
      });
    },
    all() { return this.tx('readonly', (s) => s.getAll()); },
    add(rec) { return this.tx('readwrite', (s) => s.add(rec)); },
    del(id) { return this.tx('readwrite', (s) => s.delete(id)); },
    clear() { return this.tx('readwrite', (s) => s.clear()); }
  };

  /* ---------- formaatimine ---------- */
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fm = (m) => C.fmtMin(m);
  const dfmt = {};
  function intl(opts) {
    const k = realTz() + JSON.stringify(opts);
    return dfmt[k] || (dfmt[k] = new Intl.DateTimeFormat('et-EE', Object.assign({ timeZone: realTz() }, opts)));
  }
  const fDate = (ms) => intl({ weekday: 'short', day: 'numeric', month: 'short' }).format(ms);
  const fDateFull = (ms) => intl({ day: '2-digit', month: '2-digit', year: 'numeric' }).format(ms);
  const fTime = (ms) => intl({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms);
  const fDT = (ms) => fDateFull(ms) + ' ' + fTime(ms);
  const sec = (s) => s * 1000;
  const toast = (msg) => { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => { t.hidden = true; }, 4200); };

  /* ---------- andmete laadimine ---------- */
  const cardKey = (p) => p.ident.cardNumber.slice(0, 14);

  function rebuild() {
    const groups = {};
    for (const f of state.files) for (const p of f.parsed) (groups[cardKey(p)] = groups[cardKey(p)] || []).push(p);
    const demo = state.cards.DEMO;
    state.cards = {};
    for (const k in groups) state.cards[k] = C.mergeParsed(groups[k]);
    if (demo) state.cards.DEMO = demo;
    if (!state.cards[state.cur]) state.cur = Object.keys(state.cards).filter((k) => k !== 'DEMO')[0] || Object.keys(state.cards)[0] || null;
    compute();
  }

  function compute() {
    const card = state.cards[state.cur];
    if (!card) { state.model = null; return; }
    const iv = C.buildIntervals(card.days, card.downloadTime ? sec(card.downloadTime) : 0);
    const distByUtc = {};
    for (const [k, v] of card.days) distByUtc[new Date(sec(k)).toISOString().slice(0, 10)] = v.dist;
    state.model = C.analyze(iv, { tz: realTz(), distByUtc });
    if (state.tol) { // peida alla 15 min ületused (kontrolli tolerants)
      const m = state.model;
      m.infringements = m.infringements.filter((f) => f.over >= 15);
      m.days.forEach((d) => { d.infr = m.infringements.filter((f) => f.t >= d.start && f.t < d.end).length; });
    }
  }

  async function importFiles(list) {
    let ok = 0;
    for (const f of list) {
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const parsed = C.parseAny(bytes);
        const rec = { name: f.name, bytes, parsed, id: null };
        if (parsed[0].warning) toast(f.name + ': ' + parsed[0].warning);
        if (state.persist) {
          try { rec.id = await DB.add({ name: f.name, bytes: bytes.buffer.slice(0), card: parsed.map(cardKey).join(','), at: Date.now() }); } catch (e) { /* ilma püsisalvestuseta */ }
        }
        state.files.push(rec);
        state.cur = cardKey(parsed[0]);
        ok++;
      } catch (e) {
        toast(f.name + ': ' + e.message);
      }
    }
    if (ok) { delete state.cards.DEMO; rebuild(); state.tab = 'over'; state.openDay = null; render(); toast(ok === 1 ? 'Fail loetud.' : ok + ' faili loetud.'); window.scrollTo(0, 0); }
  }

  async function restore() {
    try {
      const rows = await DB.all();
      for (const r of rows) {
        try { state.files.push({ id: r.id, name: r.name, bytes: new Uint8Array(r.bytes), parsed: C.parseAny(new Uint8Array(r.bytes)) }); } catch (e) { /* vigane kirje */ }
      }
    } catch (e) { /* IndexedDB pole saadaval */ }
    try {
      const m = /[?&]shared=(\d+)/.exec(location.search);
      if (m && 'caches' in window) {
        const c = await caches.open('shared-files');
        const reqs = await c.keys();
        const files = [];
        for (const rq of reqs) {
          const r = await c.match(rq);
          const name = decodeURIComponent(rq.url.split('/').pop());
          files.push(new File([await r.blob()], name));
          await c.delete(rq);
        }
        history.replaceState(null, '', location.pathname);
        if (files.length) { rebuild(); return importFiles(files); }
      }
    } catch (e) { /* ignoreeri */ }
    rebuild();
  }

  /* ---------- vaated ---------- */
  function render() {
    const m = state.model, card = state.cards[state.cur];
    $('#nav').hidden = !m;
    if (!m || !card) { main.innerHTML = renderEmpty(); return; }
    document.querySelectorAll('#nav [data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === state.tab)));
    const n = m.infringements.length, bd = $('#badge');
    bd.hidden = !n; bd.textContent = n;
    const view = { over: vOver, days: vDays, infr: vInfr, veh: vVeh, ev: vEv }[state.tab](card, m);
    main.innerHTML = view;
  }

  function renderEmpty() {
    return `
    <section class="card hero">
      <h1>Loe juhikaardi andmed ja näe oma sõidu- ja puhkeaegu</h1>
      <p class="muted">Lae juhikaardi allalaadimisfail (.DDD või .C1B). Rakendus joonistab päevade ajajooned, arvutab sõidu-, töö- ja puhkeajad ning leiab EL määruse 561/2006 rikkumised.</p>
      <div class="drop" id="drop">
        <button class="btn" data-act="read" type="button">Loe kaart USB-lugejast</button>
        <button class="btn line" data-act="pick" type="button">Vali juhikaardi fail</button>
        <span class="muted small">või lohista fail siia. Võid valida mitu faili korraga.</span>
        <button class="btn line small" data-act="demo" type="button">Proovi demoandmetega</button>
      </div>
      <div class="privacy"><span aria-hidden="true">&#128274;</span><span>Failid loetakse ainult selles seadmes. Midagi ei saadeta internetti.</span></div>
    </section>
    <section class="card">
      <h2>Kuidas faili kätte saada</h2>
      <ol class="steps">
        <li>Laadi kaart (või kogu sõiduki andmed) alla sõiduki tahhograafist (USB-pulgale või allalaadimisseadmega) ja too fail telefoni.</li>
        <li>Või loe kaart arvutis kaardilugejaga (nt oma ettevõtte tahhograafitarkvaraga) ja saada fail endale e-postiga.</li>
        <li>Ava fail failihalduris ja vali <b>Jaga</b> &rarr; <b>Juhikaardi analüüs</b> (kui rakendus on paigaldatud), või vajuta siin <b>Vali fail</b>.</li>
      </ol>
      <p class="muted small">Kaardi lugemine USB-lugejaga on katseline ja töötab Androidi Chrome'is, kui rakendus on avatud HTTPS-aadressilt. Sõiduki (VU) failid (.V1B, .V2B) on toetatud: tulemuseks on iga juhi tegevused selles sõidukis. 2. põlvkonna VU tugi on katseline.</p>
    </section>`;
  }

  function cardHead(card) {
    const id = card.ident, m = state.model;
    const exp = sec(id.expires), expired = id.expires && exp < Date.now();
    const keys = Object.keys(state.cards);
    const sel = keys.length > 1 ? `<label class="small muted">Kaart <select id="cardSel">${keys.map((k) => `<option value="${esc(k)}" ${k === state.cur ? 'selected' : ''}>${esc(k === 'DEMO' ? 'Demo' : state.cards[k].ident.surname + ' ' + state.cards[k].ident.firstNames)}</option>`).join('')}</select></label>` : '';
    return `<section class="card cardhead">
      <div class="row"><span class="name">${esc(id.firstNames)} ${esc(id.surname)}</span>
        ${card.demo ? '<span class="chip demo">Demoandmed</span>' : ''}
        <span class="chip ${expired ? 'bad' : 'ok'}">${expired ? 'Kaart aegunud' : 'Kaart kehtib'}</span>${sel}</div>
      <div class="kv">
        <div><span>Kaardi number</span><b>${esc(id.cardNumber)}</b></div>
        <div><span>Kehtib kuni</span><b>${id.expires ? fDateFull(exp) : '-'}</b></div>
        <div><span>Andmed</span><b>${fDateFull(m.from)} - ${fDateFull(m.to - 1)}</b></div>
        <div><span>Viimane allalaadimine</span><b>${card.downloadTime ? fDT(sec(card.downloadTime)) : '-'}</b></div>
        <div><span>Allikas</span><b>${(card.sources || ['card']).map((s) => s === 'vu' ? 'Sõiduk (VU)' : 'Juhikaart').join(' + ')}</b></div>
        <div><span>Põlvkond / failid</span><b>G${card.gen} / ${card.fileCount || 1}</b></div>
        <div><span>Ajavöönd</span><b>${esc(realTz())}</b></div>
      </div></section>`;
  }

  const legend = `<div class="legend"><span class="a3">Sõit</span><span class="a2">Töö</span><span class="a1">Valmisolek</span><span class="a0">Paus / puhkus</span><span class="a-1">Andmed puuduvad</span></div>`;

  function vOver(card, m) {
    const w = m.weeks[m.weeks.length - 1];
    const pw = m.weeks[m.weeks.length - 2];
    const consecutive = w && pw && Date.parse(pw.key) + 7 * C.DAY === Date.parse(w.key);
    const two = w ? w.drive + (consecutive ? pw.drive : 0) : 0;
    const sh = m.shifts[m.shifts.length - 1];
    const bar = (v, max) => { const p = Math.min(100, v / max * 100); return `<div class="bar ${v > max ? 'bad' : p > 85 ? 'warn' : ''}"><i style="width:${p}%"></i></div>`; };
    const dueText = m.lastWeeklyRestEnd ? fDT(m.lastWeeklyRestEnd + 144 * C.HOUR) : 'Nädalast puhkust andmetes ei leitud';
    const weekMax = Math.max(3360, ...m.weeks.map((x) => x.drive + x.work + x.avail));
    const meters = `<div class="meters">
      <div class="meter"><span class="lbl">Selle nädala sõit (piir 56 h)</span><span class="val">${fm(w ? w.drive : 0)} <small>h</small></span>${bar(w ? w.drive : 0, 3360)}</div>
      <div class="meter"><span class="lbl">Kahe nädala sõit (piir 90 h)</span><span class="val">${fm(two)} <small>h</small></span>${bar(two, 5400)}</div>
      <div class="meter"><span class="lbl">Viimase vahetuse sõit (piir 9 h)</span><span class="val">${fm(sh ? sh.drive : 0)} <small>h</small></span>${bar(sh ? sh.drive : 0, 540)}</div>
      <div class="meter"><span class="lbl">Nädalane puhkus hiljemalt</span><span class="val" style="font-size:1.05rem">${esc(dueText)}</span><span class="muted small">6 x 24 h viimase üle 24 h puhkuse lõpust</span></div>
    </div>`;
    const weeks = m.weeks.slice().reverse().map((x) => {
      const seg = (v, c) => `<i style="width:${v / weekMax * 100}%;background:var(--${c})"></i>`;
      return `<div class="week"><span class="num">${esc(x.key.slice(5))}</span>
        <div class="stack" title="Sõit ${fm(x.drive)}, töö ${fm(x.work)}, valmisolek ${fm(x.avail)}">${seg(x.drive, 'drive')}${seg(x.work, 'work')}${seg(x.avail, 'avail')}<span class="limit" style="left:${3360 / weekMax * 100}%"></span></div>
        <b class="num">${fm(x.drive)}</b></div>`;
    }).join('');
    const n = m.infringements.length;
    const status = n ? `<span class="chip bad">${n} ${n === 1 ? 'rikkumine' : 'rikkumist'}</span>` : '<span class="chip ok">Rikkumisi ei leitud</span>';
    return cardHead(card) + `
      <section class="card"><div class="row" style="justify-content:space-between"><h2>Praegune seis</h2>${status}</div>${meters}</section>
      <section class="card"><h2>Nädalad</h2><p class="muted small">Sõit h:mm nädalas (esmaspäev kuni pühapäev). Püstjoon tähistab 56 h piiri.</p>${legend}<div class="weeks" style="margin-top:12px">${weeks}</div></section>`;
  }

  const addDays = (key, n) => new Date(Date.parse(key + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  const WD = ['E', 'T', 'K', 'N', 'R', 'L', 'P'];
  const MONTHS = ['jaanuar', 'veebruar', 'märts', 'aprill', 'mai', 'juuni', 'juuli', 'august', 'september', 'oktoober', 'november', 'detsember'];
  const dayMapOf = (m) => { const o = {}; for (const d of m.days) o[d.key] = d; return o; };

  function timeline(d, tall, labels) {
    const L = d.end - d.start;
    const segs = d.parts.map((p) => {
      const w = (p.e - p.s) / L * 100;
      const lab = labels && w >= 7.5 && p.act >= 0 ? `<b>${fm((p.e - p.s) / C.MIN)}</b>` : '';
      return `<i class="act-${p.act}${p.act === 0 && p.card ? ' cardin' : ''}" style="left:${(p.s - d.start) / L * 100}%;width:${w}%" title="${C.ACT_NAMES[p.act]} ${fTime(p.s)}-${fTime(p.e)}">${lab}</i>`;
    }).join('');
    return `<div class="tl grid ${tall ? 'tall' : ''}">${segs}</div>${labels ? '' : '<div class="ticks" aria-hidden="true"><span style="left:0">0</span><span style="left:25%">6</span><span style="left:50%">12</span><span style="left:75%">18</span><span style="left:100%">24</span></div>'}`;
  }

  const seg = (v) => `<div class="seg" role="group" aria-label="Päevade vaade">${[['list', 'Nimekiri'], ['week', 'Nädalagraafik'], ['cal', 'Kalender']].map(([k, t]) => `<button type="button" data-act="dview" data-v="${k}" aria-pressed="${v === k}">${t}</button>`).join('')}</div>`;

  function vDays(card, m) {
    const v = state.dayView;
    return seg(v) + (v === 'week' ? vWeek(card, m) : v === 'cal' ? vCal(card, m) : vDayList(card, m));
  }

  /* nädalagraafik: iga päev eraldi reana, vahetuse algus/lõpp ja summad */
  function vWeek(card, m) {
    const dm = dayMapOf(m);
    const hours = '<div class="ticks wk" aria-hidden="true"><span style="left:0">0</span><span style="left:25%">6</span><span style="left:50%">12</span><span style="left:75%">18</span><span style="left:100%">24</span></div>';
    const cards = m.weeks.slice().reverse().map((w) => {
      const rows = [0, 1, 2, 3, 4, 5, 6].map((i) => {
        const key = addDays(w.key, i), d = dm[key];
        const lbl = `${WD[i]} ${key.slice(8)}.${key.slice(5, 7)}`;
        if (!d) return `<div class="wrow none"><div class="whead"><b>${lbl}</b><span class="muted small">andmeid pole</span></div></div>`;
        const shifts = m.shifts.filter((sh) => sh.s >= d.start && sh.s < d.end);
        const sinfo = shifts.map((sh) => `<span>${fTime(sh.s)} - ${fTime(sh.e)}</span><span>sõit ${fm(sh.drive)}</span>${sh.restAfter ? `<span>puhkus ${fm((sh.restAfter.e - sh.restAfter.s) / C.MIN)}</span>` : ''}`).join('');
        return `<div class="wrow"><div class="whead"><b>${lbl}</b><span class="small num">sõit ${fm(d.tot[3])} · töö ${fm(d.tot[2])}${d.tot[1] ? ' · valm. ' + fm(d.tot[1]) : ''}${d.infr ? ' <span class="chip bad">' + d.infr + '</span>' : ''}</span></div>${timeline(d, true, true)}${sinfo ? `<div class="winfo small muted">${sinfo}</div>` : ''}</div>`;
      }).join('');
      const p = Math.min(100, w.drive / 3360 * 100);
      return `<section class="card wk"><div class="dayhead"><h3>Nädal ${w.key.slice(5)} - ${addDays(w.key, 6).slice(5)}</h3><span class="num small"><b>${fm(w.drive)}</b> / 56:00</span></div>
        <div class="bar ${w.drive > 3360 ? 'bad' : p > 85 ? 'warn' : ''}"><i style="width:${p}%"></i></div>
        <div class="chips"><span style="--c:var(--drive)">Sõit ${fm(w.drive)}</span><span style="--c:var(--work)">Töö ${fm(w.work)}</span><span style="--c:var(--avail)">Valmisolek ${fm(w.avail)}</span><span style="--c:var(--rest)">Puhkus ${fm(w.rest)}</span></div>
        ${hours}${rows}</section>`;
    }).join('');
    return `<section class="card"><h2>Nädalagraafik</h2><p class="muted small">Iga päev on ribana: ribale on kirjutatud tegevuse kestus (h:mm). Rea all on vahetuse algus ja lõpp, selle sõit ning järgnev puhkus.</p>${legend}</section>${cards}`;
  }

  /* andmete järjepidevuse kalender */
  function contBreaks(card) {
    const v = card.vehicles.slice().sort((a, b) => a.first - b.first), out = [];
    for (let i = 1; i < v.length; i++) {
      const a = v[i - 1], b = v[i];
      const gap = b.odoBegin - a.odoEnd;
      if (a.plate === b.plate && gap > 2 && b.first > a.last) out.push({ t: sec(b.first), key: C.dateKey(sec(b.first), realTz()), km: gap, plate: b.plate });
    }
    return out;
  }
  function dayKind(d, m) {
    if (!d || d.tot['-1'] >= (d.end - d.start) / C.MIN - 5) return 'none';
    if (d.tot[3] > 0) return 'drive';
    if (d.tot[2] + d.tot[1] > 0) return 'work';
    return m.weeklyRests.some((r) => r.s <= d.start && r.e >= d.end) ? 'restday' : 'free';
  }
  const KIND = { drive: 'Tööpäev (sõit)', work: 'Töö ilma sõitmiseta', restday: 'Puhkepäev', free: 'Vaba päev', none: 'Andmeid pole' };

  function vCal(card, m) {
    const dm = dayMapOf(m), breaks = contBreaks(card), brk = {};
    breaks.forEach((b) => { brk[b.key] = b; });
    const first = m.days[0].key, last = m.days[m.days.length - 1].key;
    let y = +last.slice(0, 4), mo = +last.slice(5, 7);
    const months = [];
    while (y > +first.slice(0, 4) || (y === +first.slice(0, 4) && mo >= +first.slice(5, 7))) {
      const n = new Date(Date.UTC(y, mo, 0)).getUTCDate();
      const off = (new Date(Date.UTC(y, mo - 1, 1)).getUTCDay() + 6) % 7;
      let cells = '<span></span>'.repeat(off);
      for (let dd = 1; dd <= n; dd++) {
        const key = `${y}-${String(mo).padStart(2, '0')}-${String(dd).padStart(2, '0')}`, d = dm[key], kind = dayKind(d, m);
        const cin = d && d.parts.some((p) => p.card);
        const inner = `<span class="n">${dd}</span><span class="sym"></span>${cin ? '<span class="cin"></span>' : ''}${d && d.infr ? '<span class="dot"></span>' : ''}`;
        const title = `${key}: ${KIND[kind]}${brk[key] ? ', järjepidevuse katkestus' : ''}${d && d.infr ? ', ' + d.infr + ' rikkumist' : ''}`;
        cells += d ? `<button type="button" class="cd k-${kind}${brk[key] ? ' brk' : ''}" data-act="gotoday" data-key="${key}" title="${title}" aria-label="${title}">${inner}</button>` : `<div class="cd k-none${brk[key] ? ' brk' : ''}" title="${title}">${inner}</div>`;
      }
      months.push(`<section class="card"><h3>${MONTHS[mo - 1]} ${y}</h3><div class="calgrid"><b>E</b><b>T</b><b>K</b><b>N</b><b>R</b><b>L</b><b>P</b>${cells}</div></section>`);
      mo--; if (mo === 0) { mo = 12; y--; }
    }
    const lg = `<div class="legend"><span class="k-drive kk">Tööpäev (sõit)</span><span class="k-work kk">Töö ilma sõitmiseta</span><span class="k-restday kk">Puhkepäev (24 h+)</span><span class="k-free kk">Vaba päev</span><span class="k-none kk">Andmeid pole</span><span class="lgc">Roheline riba: kaart sisestatud</span><span class="lgc"><i class="dotk"></i> rikkumine</span><span class="lgc"><i class="brkk"></i> järjepidevuse katkestus</span></div>`;
    const bl = breaks.length ? `<ul class="list">${breaks.slice().reverse().map((b) => `<li class="item"><div><b>Sõiduk liikus ilma selle kaardita</b><div class="meta">${fDT(b.t)} · <span class="plate">${esc(b.plate)}</span></div><div>Odomeeter kasvas eelmise kasutuse lõpust ${b.km} km enne kaardi järgmist sisestamist.</div></div><div class="over">${b.km} km</div></li>`).join('')}</ul>`
      : '<p class="muted small" style="margin-top:12px">Katkestusi ei leitud: sama sõiduki järjestikuste kasutuste odomeetri näidud klapivad.</p>';
    return `<section class="card"><h2>Andmete järjepidevus</h2><p class="muted small">Iga päev on märgitud oma tüübi järgi. Punane alajoon tähendab, et sama sõiduki odomeeter kasvas enne kaardi järgmist sisestamist: keegi sõitis selle ajal kaardita või kaart oli teises seadmes. See on abinäitaja, mitte rikkumine. Puuduta päeva, et näha selle tegevusi.</p>${lg}${bl}</section>${months.join('')}`;
  }

  function vDayList(card, m) {
    const items = m.days.slice().reverse().map((d) => {
      const open = state.openDay === d.key;
      let detail = '';
      if (open) {
        const rows = d.parts.filter((p) => p.act !== -1 || (p.e - p.s) >= 5 * C.MIN).map((p) => `<tr><td>${fTime(p.s)} - ${fTime(p.e === d.end ? p.e - 1 : p.e)}</td><td><span class="chips" style="margin:0"><span class="a${p.act}" style="--c:var(--${['rest', 'avail', 'work', 'drive'][p.act] || 'unknown'})">${C.ACT_NAMES[p.act]}${p.act === 0 && !p.card ? ' (kaart väljas)' : ''}</span></span></td><td class="num" style="text-align:right">${fm((p.e - p.s) / C.MIN)}</td></tr>`).join('');
        const veh = card.vehicles.filter((v) => sec(v.first) < d.end && (sec(v.last) || Infinity) > d.start);
        detail = `<div class="detail"><table>${rows}</table>
          ${veh.length ? `<div class="small muted">Sõiduk: ${veh.map((v) => `<span class="plate">${esc(v.plate)}</span>`).join(' ')}</div>` : ''}
          ${d.km ? `<div class="small muted">Läbisõit kaardi järgi: <b class="num">${d.km} km</b></div>` : ''}</div>`;
      }
      const chips = [[3, 'drive'], [2, 'work'], [1, 'avail'], [0, 'rest']].map(([a, c]) => `<span style="--c:var(--${c})">${C.ACT_NAMES[a].split(' ')[0]} ${fm(d.tot[a])}</span>`).join('');
      return `<li class="day"><button type="button" data-act="day" data-key="${d.key}" aria-expanded="${open}">
        <div class="dayhead"><b>${fDate(d.start)}</b><span class="row" style="gap:6px">${d.infr ? `<span class="chip bad">${d.infr} rikk.</span>` : ''}${d.km ? `<span class="muted small num">${d.km} km</span>` : ''}</span></div>
        ${timeline(d, false)}<div class="chips">${chips}</div></button>${detail}</li>`;
    }).join('');
    return `<section class="card"><h2>Päevad</h2><p class="muted small">Puuduta päeva, et näha tegevuste täpset loendit.</p>${legend}</section><ul class="days">${items}</ul>`;
  }

  function vInfr(card, m) {
    const list = m.infringements;
    const body = list.length ? `<ul class="list">${list.map((f) => `<li class="item"><div><b>${esc(f.title)}</b><div>${esc(f.detail)}</div><div class="meta">${fDT(f.t)} · piir ${fm(f.limit)} · tegelik ${fm(f.actual)}</div></div><div class="over">+${fm(f.over)}</div></li>`).join('')}</ul>`
      : `<div class="card empty"><b>Rikkumisi ei leitud</b>Valitud perioodil ei ületatud kontrollitud piire.</div>`;
    const wr = m.weeklyRests.length ? `<section class="card"><h2>Nädalased puhkeajad</h2><div class="tablewrap"><table class="t"><thead><tr><th>Algus</th><th>Lõpp</th><th class="r">Kestus</th><th>Liik</th></tr></thead><tbody>${m.weeklyRests.slice().reverse().map((r) => `<tr><td>${fDT(r.s)}</td><td>${fDT(r.e)}</td><td class="r">${fm(r.hours * 60)}</td><td>${r.unknown ? 'Andmeid pole' : r.regular ? 'Tavaline (45 h+)' : 'Lühendatud (24-45 h)'}</td></tr>`).join('')}</tbody></table></div></section>` : '';
    return `<section class="card"><h2>EL 561/2006 kontroll</h2><p class="muted small">Kontrollin pidevat sõitu (4 h 30), igapäevast sõitu (9 h, kuni 10 h kaks korda nädalas), igapäevast puhkust (24 tunni reegel), nädalast ja kahe nädala sõitu (56 h, 90 h) ning nädalast puhkust (6 x 24 h). See on orienteeruv hinnang. Ametlikuks kontrolliks kasuta sertifitseeritud tarkvara. Lühendatud puhkuste arvu, jagatud puhkeaegu ega ületunnitöö reegleid ei kontrollita.</p></section>${body}${wr}`;
  }

  function vVeh(card) {
    const rows = card.vehicles.map((v) => `<tr><td><span class="plate">${esc(v.plate)}</span> <span class="muted small">${esc(v.nation)}</span></td><td>${fDT(sec(v.first))}</td><td>${v.last ? fDT(sec(v.last)) : '-'}</td><td class="r">${v.odoEnd >= v.odoBegin ? (v.odoEnd - v.odoBegin) : '-'} km</td><td class="r">${v.odoBegin}</td></tr>`).join('');
    return `<section class="card"><h2>Kasutatud sõidukid</h2>${rows ? `<div class="tablewrap" style="margin-top:12px"><table class="t"><thead><tr><th>Number</th><th>Sisestatud</th><th>Eemaldatud</th><th class="r">Läbisõit</th><th class="r">Odomeeter</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="muted">Sõidukite kirjeid ei leitud.</p>'}</section>`;
  }

  /* sündmuste selgitused: mida see tähendab ja mida kontrollida. sev: 3 tõsine, 2 kahtlane, 1 teadmiseks */
  const EVENT_HELP = {
    1: { sev: 2, what: 'Tahhograafi sisestati kaart, mida ta ei tunnistanud kehtivaks (aegunud, kahjustatud või muul põhjusel sobimatu).', check: ['Kontrolli kaardi kehtivust ja seisukorda.', 'Selgita, kellele kaart kuulub ja kes selle sisestas.', 'Korduvad juhtumid samal kaardil viitavad kahjustunud kaardile.'] },
    2: { sev: 3, what: 'Tahhograafi sisestati kaartide kombinatsioon, mis ei tohi koos olla (nt kaks juhikaarti sama kaardiga seotud vastuolus).', check: ['Selgita, millised kaardid olid pesades.', 'Kontrolli, kas keegi kasutas valet kaarti.'] },
    3: { sev: 3, what: 'Kaardi eelmine kasutus lõppes pärast uue kasutuse algust. Sama kaart paistab olevat korraga kahes seadmes.', check: ['Võrdle sama kaardi kasutust teistes sõidukites samal ajal.', 'Kontrolli kellaaja viga tahhograafis.', 'Kahtlus kaardi kasutamisest mitme sõiduki peal ühel ajal.'] },
    4: { sev: 3, what: 'Sõiduk liikus ajal, mil juhi pesas polnud sobivat kaarti.', check: ['Selgita, kes sõitis ja miks kaart puudus.', 'Kontrolli, kas juht sisestas hiljem käsitsi tegevused.', 'Lühikesed juhtumid võivad tulla kaardi sisestamisest liikumise ajal, pikad viitavad kaardita sõidule.', 'Võrdle sündmuse aega juhi tegevustega samal päeval.'] },
    5: { sev: 2, what: 'Kaart sisestati ajal, mil sõiduk liikus.', check: ['Kontrolli, kas toimus juhivahetus ilma peatumata.', 'Võrdle sündmuse aega juhi tegevusega: eelmine tegevus peaks olema piisavalt täpne.'] },
    6: { sev: 2, what: 'Eelmine kaardiseanss ei lõppenud korralikult (nt kaart eemaldati ootamatult või toide katkes).', check: ['Vaata, kas samal ajal oli toitekatkestus.', 'Kontrolli, kas kaart eemaldati sõidu ajal.', 'Korduvad juhtumid samal kaardil: kontrolli kaardi ja pesa seisukorda.'] },
    7: { sev: 2, what: 'Sõiduki kiirus ületas tahhograafi seadistatud piiri.', check: ['Kontrolli ületuse kestust ja maksimaalset kiirust.', 'Võrdle seadistatud piiri sõiduki tegeliku kiiruspiiriga.', 'Detailsed kiirusandmed on sõiduki (VU) failis.'] },
    8: { sev: 1, what: 'Tahhograaf kaotas hetkeks toite.', check: ['Kontrolli, kas see juhtus käivitamise ajal (siis on see tavaline).', 'Kui toide katkes sõidu ajal, uuri aku ja kaabeldust.', 'Korduvad katkestused samal ajal teiste sündmustega on kahtlased.'] },
    9: { sev: 2, what: 'Tahhograaf ei saanud liikumisandurilt korrektseid andmeid.', check: ['Kontrolli anduri ja kaabli seisukorda.', 'Korduv viga vajab töökoja kontrolli.', 'Võrdle odomeetri näitu ja sõidetud kilomeetreid.'] }
  };
  const EVENT_FAULT = { sev: 2, what: 'Tahhograaf või kaart kirjutas üles rikke.', check: ['Selgita, mis seadmel viga oli (kaart, pesa, andur, seade).', 'Korduv rike vajab töökoja kontrolli.', 'Rikke ajal tuleb andmeid käsitsi kirja panna.'] };
  const EVENT_SECURITY = { sev: 3, what: 'Tahhograafi turvasüsteem registreeris võimaliku rikkumiskatse või terviklikkuse vea.', check: ['Selgita, kas samal ajal tehti sõiduki või tahhograafi hooldust.', 'Võrdle sündmuse aega töökoja külastuste ja kalibreerimistega.', 'Korduvad turvasündmused ilma põhjuseta vajavad uurimist.'] };
  const SEV = { 3: 'Tõsine', 2: 'Kontrolli', 1: 'Teadmiseks' };

  function vEv(card) {
    const ev = card.events;
    const info = (e) => e.kind === 'fault' ? EVENT_FAULT : (EVENT_HELP[e.code] || (e.code >= 16 && e.code <= 24 ? EVENT_SECURITY : null) || { sev: 1, what: 'Tahhograafi sündmus, mida see rakendus ei tunne (kood ' + e.code + ').', check: ['Vaata täpsemat kirjeldust tahhograafi tootja materjalidest.'] });
    const nm = (e) => C.EVENT_NAMES[e.code] ? C.EVENT_NAMES[e.code] : (e.kind === 'fault' ? 'Rike (kood ' + e.code + ')' : 'Sündmus (kood ' + e.code + ')');
    const groups = {};
    ev.forEach((e) => { const k = nm(e); groups[k] = groups[k] || { n: 0, min: 0, sev: info(e).sev }; groups[k].n++; if (e.end > e.begin) groups[k].min += (e.end - e.begin) / 60; });
    const noCard = ev.filter((e) => e.kind === 'event' && e.code === 4);
    const noCardMin = noCard.reduce((s, e) => s + (e.end > e.begin ? (e.end - e.begin) / 60 : 0), 0);
    const chips = Object.keys(groups).sort((a, b) => groups[b].sev - groups[a].sev || groups[b].n - groups[a].n)
      .map((k) => `<span class="chip ${groups[k].sev >= 3 ? 'bad' : ''}">${esc(k)} ${groups[k].n}</span>`).join(' ');
    const summary = ev.length ? `<div class="row" style="gap:6px">${chips}</div>${noCard.length ? `<p class="small" style="margin:10px 0 0"><b>Sõit ilma sobiva kaardita:</b> ${noCard.length} korda, kokku <b class="num">${fm(noCardMin)}</b> h.</p>` : ''}` : '';
    const list = ev.length ? `<ul class="list">${ev.map((e) => {
      const h = info(e), id = e.kind + e.code + '-' + e.begin, open = state.openEv === id;
      const dur = e.end > e.begin ? fm((e.end - e.begin) / 60) : '';
      const detail = open ? `<div class="evd"><p style="margin:0 0 8px">${esc(h.what)}</p><b class="small">Mida kontrollida</b><ul style="margin:4px 0 0;padding-left:1.2rem">${h.check.map((c) => `<li>${esc(c)}</li>`).join('')}</ul></div>` : '';
      return `<li class="item ev sev${h.sev}"><button type="button" class="evb" data-act="ev" data-id="${id}" aria-expanded="${open}"><div><b>${esc(nm(e))}</b><div class="meta">${fDT(sec(e.begin))}${e.end ? ' - ' + fTime(sec(e.end)) : ''}${e.plate ? ' · ' + esc(e.plate) : ''}</div><span class="chip ${h.sev >= 3 ? 'bad' : ''}" style="margin-top:4px">${SEV[h.sev]}</span></div><div class="over" style="color:var(--muted)">${dur}</div></button>${detail}</li>`;
    }).join('')}</ul>` : '<div class="card empty"><b>Sündmusi ega rikkeid pole</b>Kaardil ei ole sündmuste kirjeid.</div>';
    return `<section class="card"><h2>Sündmused ja rikked</h2><p class="muted small">Kirjed, mille tahhograaf kirjutas kaardile. Puuduta kirjet, et näha selgitust ja kontrollnimekirja. Sündmus ei tähenda alati rikkumist: see on põhjus asja üle vaadata.</p>${summary}</section>${list}`;
  }

  /* ---------- eksport ---------- */
  function csv() {
    const m = state.model;
    if (!m) return '';
    const h = ['Kuupäev', 'Sõit', 'Töö', 'Valmisolek', 'Puhkus', 'Andmed puuduvad', 'Km', 'Rikkumisi'];
    const rows = m.days.map((d) => [d.key, fm(d.tot[3]), fm(d.tot[2]), fm(d.tot[1]), fm(d.tot[0]), fm(d.tot['-1']), d.km, d.infr]);
    return [h].concat(rows).map((r) => r.join(';')).join('\r\n');
  }
  function download() {
    const text = csv();
    if (!text) return toast('Pole midagi eksportida.');
    try {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' }));
      a.download = 'juhikaart-paevad.csv';
      document.body.appendChild(a); a.click(); a.remove();
    } catch (e) { toast('Allalaadimine ei õnnestunud. Kasuta nuppu Kopeeri CSV.'); }
  }
  async function copyCsv() {
    try { await navigator.clipboard.writeText(csv()); toast('CSV kopeeritud.'); } catch (e) { toast('Kopeerimine ei õnnestunud.'); }
  }

  /* ---------- seadete dialoog ---------- */
  function renderLib() {
    const keys = Object.keys(state.cards).filter((k) => k !== 'DEMO');
    $('#lib').innerHTML = keys.length ? keys.map((k) => { const c = state.cards[k]; return `<div class="row" style="justify-content:space-between;padding:4px 0"><span>${esc(c.ident.firstNames)} ${esc(c.ident.surname)}<br><span class="num">${esc(c.ident.cardNumber)} · ${c.days.size} päeva</span></span><button class="btn line small" data-del="${esc(k)}" type="button">Kustuta</button></div>`; }).join('') : 'Salvestatud kaarte pole.';
    if (keys.length) $('#lib').innerHTML += '<p class="small muted">Kustutamine eemaldab kogu faili, millest kaardi andmed pärinevad (sõiduki failis võib olla mitu juhti).</p>';
  }
  async function deleteCard(k) {
    for (const f of state.files.filter((x) => x.parsed.some((p) => cardKey(p) === k))) { if (f.id != null) { try { await DB.del(f.id); } catch (e) { /* ignoreeri */ } } }
    state.files = state.files.filter((x) => !x.parsed.some((p) => cardKey(p) === k));
    rebuild(); render(); renderLib();
  }

  /* ---------- sündmused ---------- */
  function showDemo() {
    const d = C.generateDemo(Date.now());
    state.cards.DEMO = d; state.cur = 'DEMO'; state.tab = 'over';
    compute(); render(); window.scrollTo(0, 0);
  }

  main.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const a = t.dataset.act;
    if (a === 'pick') $('#file').click();
    else if (a === 'demo') showDemo();
    else if (a === 'dview') { state.dayView = t.dataset.v; render(); window.scrollTo(0, 0); }
    else if (a === 'gotoday') { state.dayView = 'list'; state.openDay = t.dataset.key; render(); const el = document.querySelector('[data-key="' + t.dataset.key + '"]'); if (el) el.scrollIntoView({ block: 'center' }); }
    else if (a === 'ev') { state.openEv = state.openEv === t.dataset.id ? null : t.dataset.id; render(); }
    else if (a === 'day') { state.openDay = state.openDay === t.dataset.key ? null : t.dataset.key; render(); }
  });
  main.addEventListener('change', (e) => { if (e.target.id === 'cardSel') { state.cur = e.target.value; state.openDay = null; compute(); render(); } });

  $('#nav').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    state.tab = b.dataset.tab; render(); window.scrollTo(0, 0);
  });
  $('#btnAdd').addEventListener('click', () => $('#file').click());
  $('#file').addEventListener('change', (e) => { importFiles(Array.from(e.target.files)); e.target.value = ''; });
  const dlg = $('#settings');
  $('#btnSet').addEventListener('click', () => { $('#tz').value = state.tz; $('#persist').checked = state.persist; $('#tol').checked = state.tol; renderLib(); dlg.showModal ? dlg.showModal() : dlg.setAttribute('open', ''); });
  $('#btnClose').addEventListener('click', () => dlg.close());
  $('#tz').addEventListener('change', (e) => { state.tz = e.target.value; savePrefs(); compute(); render(); });
  $('#persist').addEventListener('change', async (e) => {
    state.persist = e.target.checked; savePrefs();
    if (!state.persist) { try { await DB.clear(); state.files.forEach((f) => { f.id = null; }); } catch (err) { /* ignoreeri */ } toast('Salvestatud failid kustutati. Uusi ei salvestata.'); }
    else toast('Uued failid jäävad seadmesse.');
  });
  $('#tol').addEventListener('change', (e) => { state.tol = e.target.checked; savePrefs(); compute(); render(); });
  $('#lib').addEventListener('click', (e) => { const b = e.target.closest('[data-del]'); if (b) deleteCard(b.dataset.del); });
  $('#btnCsv').addEventListener('click', download);
  $('#btnCsvCopy').addEventListener('click', copyCsv);
  $('#btnPrint').addEventListener('click', () => { dlg.close(); try { window.print(); } catch (e) { toast('Printimine pole siin saadaval.'); } });
  $('#btnWipe').addEventListener('click', async () => {
    try { await DB.clear(); } catch (e) { /* ignoreeri */ }
    state.files = []; state.cards = {}; state.cur = null; state.model = null;
    dlg.close(); render(); toast('Kõik andmed kustutatud.');
  });

  window.addEventListener('dragover', (e) => { e.preventDefault(); const d = $('#drop'); if (d) d.classList.add('over'); });
  window.addEventListener('dragleave', () => { const d = $('#drop'); if (d) d.classList.remove('over'); });
  window.addEventListener('drop', (e) => { e.preventDefault(); const d = $('#drop'); if (d) d.classList.remove('over'); if (e.dataTransfer && e.dataTransfer.files.length) importFiles(Array.from(e.dataTransfer.files)); });

  /* ---------- kaardi lugemine USB-lugejaga ---------- */
  const rd = { dlg: $('#reader'), bytes: null, lines: [], busy: false };
  function rdLog(s) {
    rd.lines.push(new Date().toLocaleTimeString('et-EE') + '  ' + s);
    const el = $('#rdLog'); el.textContent = rd.lines.join('\n'); el.scrollTop = el.scrollHeight;
  }
  function openReader() {
    rd.lines = []; rd.bytes = null; $('#rdLog').textContent = ''; $('#rdBar').style.width = '0%';
    $('#rdSave').hidden = true; $('#rdStatus').textContent = '';
    if (!window.TachoReader || !TachoReader.Ccid.supported()) {
      $('#rdStatus').textContent = 'See brauser ei toeta USB-lugejaid. Ava rakendus Androidi Chrome\'is HTTPS-aadressilt (mitte claude.ai artefaktina).';
      $('#rdGo').disabled = true;
    } else $('#rdGo').disabled = false;
    rd.dlg.showModal ? rd.dlg.showModal() : rd.dlg.setAttribute('open', '');
  }
  async function runReader() {
    if (rd.busy) return;
    rd.busy = true; $('#rdGo').disabled = true; $('#rdSave').hidden = true; rd.lines = [];
    let ccid = null;
    try {
      $('#rdStatus').textContent = 'Vali lugeja Chrome\'i aknas...';
      const dev = await TachoReader.Ccid.request();
      ccid = new TachoReader.Ccid(dev, rdLog);
      $('#rdStatus').textContent = 'Ühendan lugejaga...';
      await ccid.open();
      $('#rdStatus').textContent = 'Loen kaarti. Ära eemalda kaarti.';
      const bytes = await ccid.readCard((i, n, name) => { $('#rdBar').style.width = Math.round(i / n * 100) + '%'; $('#rdStatus').textContent = 'Loen: ' + name; });
      rd.bytes = bytes;
      rdLog('Kokku ' + bytes.length + ' baiti.');
      $('#rdStatus').textContent = 'Kaart loetud. Analüüsin...';
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
      const file = new File([bytes], 'kaart-' + stamp + '.ddd');
      $('#rdSave').hidden = false;
      await importFiles([file]);
      if (state.cards[state.cur]) { $('#rdStatus').textContent = 'Valmis.'; rd.dlg.close(); }
      else $('#rdStatus').textContent = 'Kaart loeti, aga andmeid ei õnnestunud tõlgendada. Kopeeri logi ja saada see arendajale.';
    } catch (e) {
      if (e && e.name === 'NotFoundError') $('#rdStatus').textContent = 'Lugejat ei valitud.';
      else if (e && /permissions policy/i.test(e.message || '')) { $('#rdStatus').textContent = 'USB on siin blokeeritud, sest rakendus on avatud teise lehe sees (nt claude.ai eelvaates). Ava rakenduse oma HTTPS-aadress otse Androidi Chrome\'is (või paigalda see avakuvale) ja proovi uuesti.'; rdLog('VIGA: ' + e.name + ': ' + e.message); }
      else { $('#rdStatus').textContent = 'Viga: ' + (e && e.message || e); rdLog('VIGA: ' + (e && (e.name + ': ' + e.message))); }
    } finally {
      if (ccid) await ccid.close();
      rd.busy = false; $('#rdGo').disabled = false;
    }
  }
  $('#btnRead').addEventListener('click', openReader);
  $('#rdGo').addEventListener('click', runReader);
  $('#rdClose').addEventListener('click', () => rd.dlg.close());
  $('#rdCopy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(rd.lines.join('\n')); toast('Logi kopeeritud.'); } catch (e) { toast('Kopeerimine ei õnnestunud.'); } });
  $('#rdSave').addEventListener('click', () => {
    if (!rd.bytes) return;
    try { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([rd.bytes], { type: 'application/octet-stream' })); a.download = 'juhikaart.ddd'; document.body.appendChild(a); a.click(); a.remove(); } catch (e) { toast('Allalaadimine ei õnnestunud.'); }
  });
  main.addEventListener('click', (e) => { if (e.target.closest('[data-act="read"]')) openReader(); });

  /* ---------- käivitus ---------- */
  loadPrefs();
  render();
  restore().then(render);
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) navigator.serviceWorker.register('sw.js').catch(() => { /* pole saadaval */ });
  window.__tacho = { state, importFiles, showDemo }; // silumiseks
})();
