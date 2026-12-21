/* Juhikaardi analüüs: DDD parser ja EL 561/2006 analüüsimootor.
   Töötab brauseris (window.TachoCore) ja Node'is (require). Kõik arvutused toimuvad seadmes. */
(function (root) {
  'use strict';

  const MIN = 60000, HOUR = 3600000, DAY = 86400000;
  const ACT_NAMES = { 0: 'Paus / puhkus', 1: 'Valmisolek', 2: 'Töö', 3: 'Sõit', '-1': 'Andmed puuduvad' };

  const NATIONS = {
    1: 'A', 2: 'AL', 3: 'AND', 4: 'ARM', 5: 'AZ', 6: 'B', 7: 'BG', 8: 'BIH', 9: 'BY', 10: 'CH', 11: 'CY', 12: 'CZ',
    13: 'D', 14: 'DK', 15: 'E', 16: 'EST', 17: 'F', 18: 'FIN', 19: 'FL', 20: 'FO', 21: 'GB', 22: 'GE', 23: 'GR',
    24: 'H', 25: 'HR', 26: 'I', 27: 'IRL', 28: 'IS', 29: 'KZ', 30: 'L', 31: 'LT', 32: 'LV', 33: 'M', 34: 'MC',
    35: 'MD', 36: 'MK', 37: 'N', 38: 'NL', 39: 'P', 40: 'PL', 41: 'RO', 42: 'RUS', 43: 'S', 44: 'SK', 45: 'SLO',
    46: 'SM', 47: 'TM', 48: 'TR', 49: 'UA', 50: 'V', 51: 'YU', 52: 'MNE', 53: 'SRB', 54: 'UZ', 55: 'TJ',
    253: 'EC', 254: 'EUR', 255: 'WLD'
  };

  const EVENT_NAMES = {
    1: 'Kehtetu kaardi sisestamine', 2: 'Kaartide konflikt', 3: 'Ajaline kattuvus',
    4: 'Sõit ilma sobiva kaardita', 5: 'Kaardi sisestamine sõidu ajal', 6: 'Eelmine kaardiseanss lõpetamata',
    7: 'Kiiruse ületamine', 8: 'Toitekatkestus', 9: 'Liikumisandmete viga',
    16: 'Turvarikke katse', 17: 'Liikumisanduri autentimise viga', 18: 'Juhikaardi autentimise viga', 19: 'Liikumisanduri loata vahetus',
    20: 'Kaardi andmete sisendi terviklikkuse viga', 21: 'Salvestatud andmete terviklikkuse viga', 22: 'Sisemine andmeedastuse viga',
    23: 'Korpuse loata avamine', 24: 'Riistvara sabotaaž',
    48: 'Salvestusseadme rike', 49: 'Seadme sisemine rike', 50: 'Printeri rike', 51: 'Displei rike', 52: 'Allalaadimise rike', 53: 'Anduri rike', 64: 'Kaardi rike'
  };

  /* ---------- baidihelperid ---------- */
  const u16 = (d, o) => (d[o] << 8) | d[o + 1];
  const u24 = (d, o) => (d[o] << 16) | (d[o + 1] << 8) | d[o + 2];
  const u32 = (d, o) => ((d[o] << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3]) >>> 0;
  const bcd = (d, o, n) => { let s = ''; for (let i = 0; i < n; i++) s += d[o + i].toString(16).padStart(2, '0'); return s; };

  function decodeText(bytes, cp) {
    let end = bytes.length;
    while (end > 0 && (bytes[end - 1] === 0 || bytes[end - 1] === 0x20)) end--;
    const b = bytes.subarray(0, end);
    let label = 'iso-8859-1';
    if (cp >= 2 && cp <= 16 && cp !== 12) label = 'iso-8859-' + cp;
    try { return new TextDecoder(label).decode(b).replace(/\u0000/g, '').trim(); }
    catch (e) { return String.fromCharCode.apply(null, Array.from(b)).trim(); }
  }
  const cpText = (d, o, len) => decodeText(d.subarray(o + 1, o + len), d[o]);
  const realTime = (d, o) => { const v = u32(d, o); return v === 0 || v === 0xFFFFFFFF ? 0 : v; };

  /* ---------- tegevusmuutuse kodeerimine (16 bitti) ---------- */
  // s c p aa ttttttttttt : s=pesa, c=meeskond, p=kaart väljas, aa=tegevus, t=minutid UTC päeva algusest
  function decChange(x) {
    return { slot: (x >> 15) & 1, crew: (x >> 14) & 1, out: (x >> 13) & 1, act: (x >> 11) & 3, min: x & 0x7FF };
  }
  function encChange(o) {
    return ((o.slot ? 1 : 0) << 15) | ((o.crew ? 1 : 0) << 14) | ((o.out ? 1 : 0) << 13) | ((o.act & 3) << 11) | (o.min & 0x7FF);
  }

  /* ---------- DDD parser ---------- */
  function parseActivity(d, now) {
    if (d.length < 4 + 12) return [];
    const oldest = u16(d, 0), newest = u16(d, 2);
    const buf = d.subarray(4), N = buf.length;
    if (newest >= N || oldest >= N) return [];
    const b = (i) => buf[((i % N) + N) % N];
    const w = (i) => (b(i) << 8) | b(i + 1);
    const recs = [];
    let pos = newest, guard = 0;
    const minDate = 1104537600, maxDate = Math.floor(now / 1000) + 2 * 86400; // 2005-01-01 ... homme
    while (guard++ < 5000) {
      const prevLen = w(pos), len = w(pos + 2);
      if (len < 12 || len > N || (len - 12) % 2) break;
      const date = (((b(pos + 4) << 24) | (b(pos + 5) << 16) | (b(pos + 6) << 8) | b(pos + 7)) >>> 0);
      if (date < minDate || date > maxDate) break;
      const dist = w(pos + 10);
      const n = (len - 12) >> 1, changes = [];
      for (let i = 0; i < n; i++) changes.push(w(pos + 12 + 2 * i));
      recs.push({ date, dist, changes });
      if (pos === oldest) break;
      if (prevLen < 12 || prevLen > N) break;
      pos = (pos - prevLen + N) % N;
    }
    return recs;
  }

  function parseIdentification(d) {
    if (d.length < 143) return null;
    return {
      nation: NATIONS[d[0]] || '?',
      cardNumber: decodeText(d.subarray(1, 17), 1),
      authority: cpText(d, 17, 36),
      issued: realTime(d, 53), validFrom: realTime(d, 57), expires: realTime(d, 61),
      surname: cpText(d, 65, 36),
      firstNames: cpText(d, 101, 36),
      birth: (() => { const s = bcd(d, 137, 4); return s.length === 8 ? s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6) : ''; })(),
      language: decodeText(d.subarray(141, 143), 1)
    };
  }

  function parseVehicles(d, gen2) {
    const out = [];
    let size = 0;
    if (gen2 && (d.length - 2) % 48 === 0) size = 48;
    else if ((d.length - 2) % 31 === 0) size = 31;
    else if ((d.length - 2) % 48 === 0) size = 48;
    if (!size) return out;
    for (let o = 2; o + size <= d.length; o += size) {
      const first = realTime(d, o + 6), last = realTime(d, o + 10);
      if (!first) continue;
      out.push({
        odoBegin: u24(d, o), odoEnd: u24(d, o + 3), first, last,
        nation: NATIONS[d[o + 14]] || '', plate: cpText(d, o + 15, 14),
        vin: size === 48 ? decodeText(d.subarray(o + 31, o + 48), 1) : ''
      });
    }
    return out;
  }

  function parseEvents(d, kind) {
    const out = [];
    for (let o = 0; o + 24 <= d.length; o += 24) {
      const begin = realTime(d, o + 1);
      if (!begin) continue;
      out.push({ kind, code: d[o], begin, end: realTime(d, o + 5), nation: NATIONS[d[o + 9]] || '', plate: cpText(d, o + 10, 14) });
    }
    return out;
  }

  function parseDDD(u8, now) {
    now = now || Date.now();
    if (u8.length < 30) throw new Error('Fail on liiga väike, et olla juhikaardi andmefail.');
    if (u8[0] === 0x76 && u8[1] >= 1 && u8[1] <= 5)
      throw new Error('See on sõiduki tahhograafi (VU) fail. Praegu loen ainult juhikaardi faile (.DDD, .C1B).');
    const raw = [];
    let p = 0;
    while (p + 5 <= u8.length) {
      const fid = u16(u8, p), type = u8[p + 2], len = u16(u8, p + 3);
      p += 5;
      if (p + len > u8.length) break;
      raw.push({ fid, type, data: u8.subarray(p, p + len) });
      p += len;
    }
    const get = (fid, type) => { const r = raw.find(x => x.fid === fid && x.type === type); return r ? r.data : null; };
    const g1 = (fid) => get(fid, 0), g2 = (fid) => get(fid, 2);
    const ident = parseIdentification(g1(0x0520) || g2(0x0520) || new Uint8Array(0));
    if (!ident) throw new Error('Ei leidnud juhikaardi isikuandmeid. Kontrolli, et fail on juhikaardi allalaadimine (DDD).');

    const days = new Map();
    // 1. ja 2. põlvkonna puhver võivad sama päeva kohta erineda (G2 saab kirjutusi ainult 2. põlvkonna sõidukitest): jäta täielikum päev
    const addDays = (d) => { if (!d) return; for (const r of parseActivity(d, now)) { const old = days.get(r.date); if (!old || r.changes.length >= old.changes.length) days.set(r.date, { changes: r.changes, dist: Math.max(r.dist, old ? old.dist : 0) }); } };
    addDays(g1(0x0504));
    addDays(g2(0x0504));

    let vehicles = [];
    if (g1(0x0505)) vehicles = vehicles.concat(parseVehicles(g1(0x0505), false));
    if (g2(0x0505)) vehicles = vehicles.concat(parseVehicles(g2(0x0505), true));
    const events = [].concat(
      g1(0x0502) ? parseEvents(g1(0x0502), 'event') : [], g2(0x0502) ? parseEvents(g2(0x0502), 'event') : [],
      g1(0x0503) ? parseEvents(g1(0x0503), 'fault') : [], g2(0x0503) ? parseEvents(g2(0x0503), 'fault') : []);
    const dl = g1(0x050E) || g2(0x050E);
    const downloadTime = dl && dl.length >= 4 ? realTime(dl, 0) : 0;

    return {
      ident, days, vehicles: dedupe(vehicles, v => v.plate + '|' + v.first),
      events: dedupe(events, e => e.kind + e.code + '|' + e.begin),
      downloadTime, gen: raw.some(r => r.type === 2) ? 2 : 1, source: 'card'
    };
  }

  function dedupe(arr, keyFn) {
    const seen = new Set(), out = [];
    for (const x of arr) { const k = keyFn(x); if (!seen.has(k)) { seen.add(k); out.push(x); } }
    return out;
  }

  /* Ühendab sama kaardi mitu allalaadimist; hilisem allalaadimine kirjutab päeva üle. */
  function mergeParsed(list) {
    // sõiduki (VU) päevad täidavad ainult augud: kaardi päev on alati täielikum
    const rank = (p) => p.source === 'vu' ? 0 : 1;
    const sorted = list.slice().sort((a, b) => rank(a) - rank(b) || (a.downloadTime || 0) - (b.downloadTime || 0));
    const days = new Map();
    let vehicles = [], events = [];
    for (const p of sorted) {
      for (const [k, v] of p.days) days.set(k, v);
      vehicles = vehicles.concat(p.vehicles); events = events.concat(p.events);
    }
    const last = sorted[sorted.length - 1];
    return {
      ident: last.ident, days,
      vehicles: dedupe(vehicles, v => v.plate + '|' + v.first).sort((a, b) => b.first - a.first),
      events: dedupe(events, e => e.kind + e.code + '|' + e.begin).sort((a, b) => b.begin - a.begin),
      downloadTime: last.downloadTime, gen: Math.max.apply(null, sorted.map(p => p.gen)),
      fileCount: sorted.length, sources: Array.from(new Set(sorted.map(p => p.source || 'card')))
    };
  }

  /* ---------- ajajooned ---------- */
  function buildIntervals(days, endAt) {
    const keys = Array.from(days.keys()).sort((a, b) => a - b);
    let out = [], prevEnd = null;
    for (const k of keys) {
      const base = k * 1000;
      const ch = days.get(k).changes.map(decChange).sort((a, b) => a.min - b.min);
      if (!ch.length) continue;
      if (prevEnd !== null && base > prevEnd) out.push({ s: prevEnd, e: base, act: -1, card: false });
      if (ch[0].min > 0) out.push({ s: base, e: base + ch[0].min * MIN, act: -1, card: false });
      for (let i = 0; i < ch.length; i++) {
        const s = base + ch[i].min * MIN;
        const e = i + 1 < ch.length ? base + ch[i + 1].min * MIN : base + DAY;
        if (e > s) out.push({ s, e, act: ch[i].act, card: !ch[i].out, crew: !!ch[i].crew });
      }
      prevEnd = base + DAY;
    }
    if (endAt && out.length) {
      const lastBase = keys[keys.length - 1] * 1000;
      if (endAt > lastBase && endAt < lastBase + DAY)
        out = out.filter(iv => iv.s < endAt).map(iv => iv.e > endAt ? Object.assign({}, iv, { e: endAt }) : iv);
    }
    const merged = [];
    for (const iv of out) {
      const m = merged[merged.length - 1];
      if (m && m.e === iv.s && m.act === iv.act && m.card === iv.card) m.e = iv.e; else merged.push(Object.assign({}, iv));
    }
    return merged;
  }

  /* segmentid {s,e,act,card} -> päevade kaart (demoandmed ja testid) */
  function segmentsToDays(segs) {
    const map = new Map();
    for (const sg of segs) {
      for (let d = Math.floor(sg.s / DAY) * DAY; d < sg.e; d += DAY) {
        const t = Math.max(sg.s, d);
        const key = d / 1000;
        if (!map.has(key)) map.set(key, { changes: [], dist: 0, _e: [] });
        map.get(key)._e.push({ min: Math.round((t - d) / MIN), act: sg.act, out: !sg.card });
      }
    }
    for (const v of map.values()) {
      v._e.sort((a, b) => a.min - b.min);
      v.changes = v._e.map(e => encChange({ slot: 0, crew: 0, out: e.out, act: e.act, min: e.min }));
      delete v._e;
    }
    return map;
  }

  /* ---------- ajavöönd ---------- */
  const fmtCache = {};
  function parts(ms, tz) {
    const f = fmtCache[tz] || (fmtCache[tz] = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    }));
    const o = {};
    for (const p of f.formatToParts(new Date(ms))) o[p.type] = p.value;
    return { y: +o.year, m: +o.month, d: +o.day, h: +o.hour % 24, mi: +o.minute, s: +o.second };
  }
  function offsetAt(ms, tz) {
    if (tz === 'UTC') return 0;
    const p = parts(ms, tz);
    return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
  }
  function dayStart(ms, tz) {
    if (tz === 'UTC') return Math.floor(ms / DAY) * DAY;
    const p = parts(ms, tz);
    const s0 = Date.UTC(p.y, p.m - 1, p.d);
    const s1 = s0 - offsetAt(ms, tz);
    return s0 - offsetAt(s1, tz);
  }
  function dateKey(ms, tz) {
    const p = parts(ms, tz);
    return p.y + '-' + String(p.m).padStart(2, '0') + '-' + String(p.d).padStart(2, '0');
  }
  function mondayKey(ms, tz) {
    const p = parts(ms, tz);
    const dow = (new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay() + 6) % 7;
    return new Date(Date.UTC(p.y, p.m - 1, p.d) - dow * DAY).toISOString().slice(0, 10);
  }

  /* ---------- analüüs ---------- */
  function analyze(intervals, opts) {
    opts = opts || {};
    const tz = opts.tz || 'UTC';
    const distByUtc = opts.distByUtc || {};
    const res = { days: [], weeks: [], infringements: [], shifts: [], weeklyRests: [], tz, from: 0, to: 0, lastWeeklyRestEnd: 0 };
    if (!intervals.length) return res;
    res.from = intervals[0].s; res.to = intervals[intervals.length - 1].e;

    /* päevad */
    const dayMap = new Map();
    for (const iv of intervals) {
      let s = iv.s;
      while (s < iv.e) {
        const ds = dayStart(s, tz);
        const de = dayStart(ds + 30 * HOUR, tz);
        const e = Math.min(iv.e, de);
        const key = dateKey(ds, tz);
        let d = dayMap.get(key);
        if (!d) { d = { key, start: ds, end: de, tot: { 0: 0, 1: 0, 2: 0, 3: 0, '-1': 0 }, parts: [] }; dayMap.set(key, d); }
        d.tot[iv.act] += (e - s) / MIN;
        d.parts.push({ s, e, act: iv.act, card: iv.card });
        s = e;
      }
    }
    res.days = Array.from(dayMap.values()).sort((a, b) => a.start - b.start);
    for (const d of res.days) {
      d.km = distByUtc[new Date(d.start).toISOString().slice(0, 10)] || 0;
      d.known = d.tot[0] + d.tot[1] + d.tot[2] + d.tot[3];
      d.infr = 0;
    }

    /* nädalad */
    const wk = new Map();
    for (const d of res.days) {
      const k = mondayKey(d.start, tz);
      let w = wk.get(k);
      if (!w) { w = { key: k, drive: 0, work: 0, avail: 0, rest: 0, km: 0, days: 0 }; wk.set(k, w); }
      w.drive += d.tot[3]; w.work += d.tot[2]; w.avail += d.tot[1]; w.rest += d.tot[0]; w.km += d.km; w.days++;
    }
    res.weeks = Array.from(wk.values()).sort((a, b) => a.key < b.key ? -1 : 1);

    const infr = [];
    const add = (o) => infr.push(o);

    /* külgnevad puhkeintervallid (kaart sees / väljas / andmed puuduvad) on reeglite jaoks üks puhkeaeg */
    const ivr = [];
    for (const iv of intervals) {
      const last = ivr[ivr.length - 1];
      if (iv.act <= 0) {
        if (last && last.act <= 0 && last.e === iv.s) { last.e = iv.e; last.unknown = last.unknown && iv.act === -1; }
        else ivr.push({ s: iv.s, e: iv.e, act: 0, card: iv.card, unknown: iv.act === -1 });
      } else ivr.push(iv);
    }

    /* 1) pidev sõit 4 h 30 */
    {
      let acc = 0, b15 = false, open = null;
      const flush = () => {
        if (open) add({
          t: open.t, type: 'continuous', title: 'Pidev sõit üle 4 h 30',
          detail: 'Sõitsid ' + fmtMin(open.max) + ' ilma piisava pausita.',
          limit: 270, actual: open.max, over: open.max - 270
        });
        acc = 0; b15 = false; open = null;
      };
      for (const iv of ivr) {
        const len = (iv.e - iv.s) / MIN;
        if (iv.act === 3) {
          acc += len;
          if (acc > 270) {
            if (!open) open = { t: iv.e - (acc - 270) * MIN, max: acc };
            open.max = acc;
          }
        } else if (iv.act === 0 || iv.act === -1) {
          if (len >= 45 || (len >= 30 && b15)) flush();
          else if (len >= 15) b15 = true;
        }
      }
      flush();
    }

    /* 2) töövahetused: igapäevane sõit ja puhkeaeg */
    {
      const isRest = iv => iv.act <= 0;
      let cur = null, lastRest = null;
      const shifts = [];
      for (const iv of ivr) {
        const len = iv.e - iv.s;
        if (isRest(iv)) {
          if (len >= 9 * HOUR) {
            if (cur) { cur.restAfter = iv; shifts.push(cur); cur = null; }
            lastRest = iv;
          } else if (cur && len >= 3 * HOUR) cur.maxMid = Math.max(cur.maxMid, len);
          continue;
        }
        if (!cur) cur = { s: iv.s, e: iv.e, drive: 0, work: 0, avail: 0, restBefore: lastRest, restAfter: null, maxMid: 0, restKind: null };
        cur.e = iv.e;
        if (iv.act === 3) cur.drive += (iv.e - iv.s) / MIN; else if (iv.act === 2) cur.work += (iv.e - iv.s) / MIN; else cur.avail += (iv.e - iv.s) / MIN;
      }
      if (cur) shifts.push(cur);
      res.shifts = shifts;

      const ext = new Map();
      let reduced = 0;
      for (const sh of shifts) {
        if (sh.drive > 600) {
          add({ t: sh.s, type: 'daily', title: 'Igapäevane sõit üle 10 h', detail: 'Vahetuse sõiduaeg ' + fmtMin(sh.drive) + '.', limit: 600, actual: sh.drive, over: sh.drive - 600 });
        } else if (sh.drive > 540) {
          const wkKey = mondayKey(sh.s, tz);
          const n = (ext.get(wkKey) || 0) + 1;
          ext.set(wkKey, n);
          sh.extended = n;
          if (n > 2) add({ t: sh.s, type: 'daily', title: 'Üle 9 h sõit rohkem kui 2 korda nädalas', detail: 'Vahetuse sõiduaeg ' + fmtMin(sh.drive) + ', see on ' + n + '. pikendatud päev nädalas.', limit: 540, actual: sh.drive, over: sh.drive - 540 });
        }
        // 24 tunni aken algab eelmise igapäevase või nädalase puhkuse lõpust; kui andmed algavad vahetuse keskelt, akent ei saa kontrollida
        if (sh.restAfter && sh.restBefore) {
          const S = sh.restBefore.e;
          const taken = Math.min(sh.restAfter.e, S + 24 * HOUR) - sh.restAfter.s;
          if (sh.restAfter.e - sh.restAfter.s >= 24 * HOUR && taken >= 9 * HOUR) { sh.restKind = 'weekly'; reduced = 0; }
          else if (taken >= 11 * HOUR || (taken >= 9 * HOUR && sh.maxMid >= 3 * HOUR)) sh.restKind = 'regular';
          else if (taken >= 9 * HOUR) { sh.restKind = 'reduced'; reduced++; }
          else {
            sh.restKind = 'short';
            const short = Math.round((9 * HOUR - taken) / MIN);
            const span = sh.e - sh.s, hint = span > 30 * HOUR && sh.drive * MIN < 0.25 * span ? ' Vahetus kestis ' + fmtMin(Math.round(span / MIN)) + ' ja sõitu oli sellest vähe: tõenäoliselt jäi kaart tahhograafi.' : '';
            add({ t: sh.s, type: 'rest', title: 'Igapäevane puhkeaeg liiga hilja', detail: '24 tunni jooksul eelmise puhkuse lõpust ei jõudnud võtta vähemalt 9 h puhkust (puudu ' + fmtMin(short) + ').' + hint, limit: 540, actual: Math.round(taken / MIN), over: short });
          }
          if (sh.restKind === 'reduced' && reduced > 3) add({ t: sh.restAfter.s, type: 'rest', title: 'Lühendatud igapäevaseid puhkeaegu üle 3', detail: 'See on ' + reduced + '. lühendatud (9-11 h) puhkeaeg nädalaste puhkuste vahel.', limit: 3, actual: reduced, over: reduced - 3 });
        }
      }
    }

    /* 3) nädalane ja kahenädalane sõit */
    for (let i = 0; i < res.weeks.length; i++) {
      const w = res.weeks[i];
      const t = Date.parse(w.key + 'T00:00:00Z');
      if (w.drive > 56 * 60) add({ t, type: 'weekly', title: 'Nädala sõit üle 56 h', detail: 'Nädal ' + w.key + ': sõit ' + fmtMin(w.drive) + '.', limit: 3360, actual: w.drive, over: w.drive - 3360 });
      const prev = res.weeks[i - 1];
      if (prev && Date.parse(prev.key + 'T00:00:00Z') + 7 * DAY === t) {
        const sum = prev.drive + w.drive;
        if (sum > 90 * 60) add({ t, type: 'fortnight', title: 'Kahe nädala sõit üle 90 h', detail: 'Nädalad ' + prev.key + ' ja ' + w.key + ': kokku ' + fmtMin(sum) + '.', limit: 5400, actual: sum, over: sum - 5400 });
      }
    }

    /* 4) nädalane puhkeaeg (>= 24 h puhkused, 6 x 24 h reegel) */
    {
      const rests = ivr.filter(iv => iv.act <= 0 && iv.e - iv.s >= 24 * HOUR);
      res.weeklyRests = rests.map(r => ({ s: r.s, e: r.e, hours: (r.e - r.s) / HOUR, regular: (r.e - r.s) >= 45 * HOUR, unknown: !!r.unknown }));
      for (let i = 1; i < rests.length; i++) {
        const gap = rests[i].s - rests[i - 1].e;
        if (gap > 144 * HOUR) add({ t: rests[i - 1].e + 144 * HOUR, type: 'weeklyrest', title: 'Nädalane puhkeaeg liiga hilja', detail: 'Eelmise nädalase puhkuse lõpust möödus ' + fmtMin(Math.round(gap / MIN)) + ' enne järgmist (lubatud 144 h).', limit: 144 * 60, actual: Math.round(gap / MIN), over: Math.round(gap / MIN) - 144 * 60 });
      }
      if (rests.length) {
        const lastEnd = rests[rests.length - 1].e;
        res.lastWeeklyRestEnd = lastEnd;
        if (res.to - lastEnd > 144 * HOUR) add({ t: lastEnd + 144 * HOUR, type: 'weeklyrest', title: 'Nädalane puhkeaeg liiga hilja', detail: 'Viimasest üle 24 h puhkusest on möödas ' + fmtMin(Math.round((res.to - lastEnd) / MIN)) + '.', limit: 144 * 60, actual: Math.round((res.to - lastEnd) / MIN), over: Math.round((res.to - lastEnd) / MIN) - 144 * 60 });
      }
    }

    infr.sort((a, b) => b.t - a.t);
    for (const f of infr) {
      const d = res.days.find(x => f.t >= x.start && f.t < x.end);
      if (d) d.infr++;
    }
    res.infringements = infr;
    return res;
  }

  function fmtMin(m) {
    m = Math.round(m);
    const sign = m < 0 ? '-' : '';
    m = Math.abs(m);
    return sign + Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0');
  }

  /* ---------- demoandmed ---------- */
  function generateDemo(now) {
    now = now || Date.now();
    let seed = 20240611;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const today = Math.floor(now / DAY) * DAY;
    const startDay = today - 29 * DAY;
    const segs = [];
    let t = startDay;
    const push = (dur, act, card) => { segs.push({ s: t, e: t + dur * MIN, act, card: card !== false }); t += dur * MIN; };
    const dist = new Map();
    for (let i = 0; i < 29; i++) {
      const dayMs = startDay + i * DAY;
      const dow = (new Date(dayMs).getUTCDay() + 6) % 7; // 0 = E
      if (t < dayMs) { push((dayMs - t) / MIN, 0, false); }
      if (dow >= 5 && !(dow === 5 && i % 14 === 5)) { continue; } // nädalavahetus: puhkus
      const startMin = 300 + Math.round(rnd() * 90);
      if (t < dayMs + startMin * MIN) push((dayMs + startMin * MIN - t) / MIN, 0, false);
      push(15, 2); // laadimine
      let d1 = 235 + Math.round(rnd() * 30), d2 = 215 + Math.round(rnd() * 45), d3 = 0;
      if (i === 9) d1 = 310; // pidev sõit üle 4:30
      if (i === 16) { d1 = 268; d2 = 268; d3 = 95; } // päev üle 10 h
      push(d1, 3); push(45, 0); push(d2, 3);
      if (d3) { push(45, 0); push(d3, 3); }
      push(20 + Math.round(rnd() * 20), 2); push(10, 1);
      dist.set(dayMs / 1000, Math.round((d1 + d2 + d3) * 0.9));
    }
    if (t < today + 6 * HOUR) push((today + 6 * HOUR - t) / MIN, 0, false);
    const days = segmentsToDays(segs);
    for (const [k, v] of days) v.dist = dist.get(k) || 0;
    const plate = 'EST 123ABC';
    return {
      ident: { nation: 'EST', cardNumber: '1100000000000100', authority: 'Demo (Transpordiamet)', issued: Math.floor((today - 400 * DAY) / 1000), validFrom: Math.floor((today - 400 * DAY) / 1000), expires: Math.floor((today + 1300 * DAY) / 1000), surname: 'Tamm', firstNames: 'Mart', birth: '1985-04-12', language: 'et' },
      days,
      vehicles: [{ odoBegin: 412300, odoEnd: 418820, first: Math.floor((startDay + 6 * HOUR) / 1000), last: Math.floor((today + 5 * HOUR) / 1000), nation: 'EST', plate, vin: '' }],
      events: [{ kind: 'event', code: 7, begin: Math.floor((startDay + 12 * DAY + 9 * HOUR) / 1000), end: Math.floor((startDay + 12 * DAY + 9 * HOUR + 4 * MIN) / 1000), nation: 'EST', plate },
        { kind: 'event', code: 6, begin: Math.floor((startDay + 20 * DAY + 5 * HOUR) / 1000), end: Math.floor((startDay + 20 * DAY + 5 * HOUR + 2 * MIN) / 1000), nation: 'EST', plate }],
      downloadTime: Math.floor((today + 5 * HOUR + 30 * MIN) / 1000), gen: 2, fileCount: 1, demo: true
    };
  }

  const api = {
    MIN, HOUR, DAY, ACT_NAMES, EVENT_NAMES, parseDDD, mergeParsed, buildIntervals, analyze, segmentsToDays,
    generateDemo, decChange, encChange, fmtMin, dayStart, dateKey, mondayKey, parts, NATIONS, decodeText, realTime
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.TachoCore = api;
})(typeof self !== 'undefined' ? self : this);
