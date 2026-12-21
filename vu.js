/* Sõiduki tahhograafi (VU) allalaadimisfailide parser (.V1B, .V2B, .DDD, .TGD).
   1. põlvkond (TREP 0x01..0x05): sihitud vormingu järgi, kontrollitud sünteetilise failiga.
   2. põlvkond (TREP 0x21..0x25, 0x31..0x35): KATSELINE, kirjutatud kirjeteemassiivide põhjal, päris failiga testimata.
   Tulemus on üks mudel iga juhi kohta (kaardi number), nii et edasine analüüs on sama mis juhikaardil. */
(function (root) {
  'use strict';
  const core = (typeof module !== 'undefined' && module.exports) ? require('./core.js') : root.TachoCore;
  const { DAY, MIN, NATIONS, decodeText, segmentsToDays, decChange } = core;

  const u8at = (d, o) => d[o];
  const u16 = (d, o) => (d[o] << 8) | d[o + 1];
  const u24 = (d, o) => (d[o] << 16) | (d[o + 1] << 8) | d[o + 2];
  const u32 = (d, o) => ((d[o] << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3]) >>> 0;
  const cpText = (d, o, len) => decodeText(d.subarray(o + 1, o + len), d[o]);
  const rt = (d, o) => { const v = u32(d, o); return v === 0 || v === 0xFFFFFFFF ? 0 : v; };

  const isTrep = (t) => (t >= 1 && t <= 5) || (t >= 0x21 && t <= 0x25) || (t >= 0x31 && t <= 0x35);
  const isVU = (u8) => u8.length > 2 && u8[0] === 0x76 && isTrep(u8[1]);

  function readIW(d, o, rs, gen2) {
    const s = gen2 && rs >= 130 ? 1 : 0;
    return {
      surname: cpText(d, o, 36), firstNames: cpText(d, o + 36, 36),
      cardType: d[o + 72], state: d[o + 73], cardNumber: decodeText(d.subarray(o + 74, o + 90), 1),
      expiry: rt(d, o + 90 + s), ins: rt(d, o + 94 + s), odoIns: u24(d, o + 98 + s),
      slot: d[o + 101 + s], wd: u32(d, o + 102 + s), odoWd: u24(d, o + 106 + s)
    };
  }
  const cardNo = (d, o) => decodeText(d.subarray(o + 2, o + 18), 1);

  function parseVU(u8, now) {
    now = now || Date.now();
    const n = u8.length;
    let p = 0, gen = 1, warning = '';
    const ctx = { vin: '', plate: '', nation: '', download: 0, current: 0 };
    const dayBlocks = [];
    const vuEvents = [];

    const need = (k) => { if (p + k > n) throw new Error('Fail lõppeb ootamatult (nihe ' + p + ').'); };
    const skip = (k) => { need(k); p += k; };

    function g1(trep) {
      if (trep === 1) {
        skip(388);
        need(17 + 15 + 4 + 8 + 1 + 58);
        ctx.vin = decodeText(u8.subarray(p, p + 17), 1); p += 17;
        ctx.nation = NATIONS[u8[p]] || ''; ctx.plate = cpText(u8, p + 1, 14); p += 15;
        ctx.current = rt(u8, p); p += 4 + 8 + 1;
        ctx.download = rt(u8, p); p += 58;
        need(1); const locks = u8[p++]; skip(locks * 98);
        need(1); const ctl = u8[p++]; skip(ctl * 31);
        skip(128);
      } else if (trep === 2) {
        need(4 + 3 + 2);
        const date = u32(u8, p); p += 4;
        const odoMid = u24(u8, p); p += 3;
        const nIW = u16(u8, p); p += 2;
        const iw = [];
        for (let i = 0; i < nIW; i++) { need(129); iw.push(readIW(u8, p, 129, false)); p += 129; }
        need(2); const nCh = u16(u8, p); p += 2;
        need(nCh * 2);
        const changes = [];
        for (let i = 0; i < nCh; i++) changes.push(u16(u8, p + 2 * i));
        p += nCh * 2;
        need(1); const nPl = u8[p++]; skip(nPl * 28);
        need(2); const nSc = u16(u8, p); p += 2; skip(nSc * 5);
        skip(128);
        dayBlocks.push({ date, odoMid, iw, changes });
      } else if (trep === 3) {
        need(1); const nF = u8[p++];
        need(nF * 82);
        for (let i = 0; i < nF; i++) { const o = p + i * 82; vuEvents.push({ kind: 'fault', code: u8[o], begin: rt(u8, o + 2), end: rt(u8, o + 6), cards: [0, 1, 2, 3].map((k) => cardNo(u8, o + 10 + k * 18)) }); }
        p += nF * 82;
        need(1); const nE = u8[p++];
        need(nE * 83);
        for (let i = 0; i < nE; i++) { const o = p + i * 83; vuEvents.push({ kind: 'event', code: u8[o], begin: rt(u8, o + 2), end: rt(u8, o + 6), cards: [0, 1, 2, 3].map((k) => cardNo(u8, o + 10 + k * 18)) }); }
        p += nE * 83;
        skip(9);
        need(1); const nO = u8[p++]; skip(nO * 31);
        need(1); const nT = u8[p++]; skip(nT * 98);
        skip(128);
      } else if (trep === 4) {
        need(2); const nb = u16(u8, p); p += 2; skip(nb * 64); skip(128);
      } else if (trep === 5) {
        skip(108 + 20);
        need(1); const nc = u8[p++]; skip(nc * 167); skip(128);
      }
    }

    // 2. põlvkond: kirjeteemassiivid (tüüp 1 B, kirje suurus 2 B, kirjete arv 2 B)
    function g2(trep) {
      const arrays = [];
      while (p < n && !(u8[p] === 0x76 && p + 1 < n && isTrep(u8[p + 1]))) {
        need(5);
        const type = u8[p], size = u16(u8, p + 1), count = u16(u8, p + 3);
        p += 5; need(size * count);
        arrays.push({ type, size, count, off: p });
        p += size * count;
      }
      const base = trep & 0x0F;
      const first = (t) => arrays.find((a) => a.type === t);
      if (base === 1) {
        const v = first(0x0A), r = first(0x0B), dl = first(0x14), cur = first(0x03);
        if (v && v.count) ctx.vin = decodeText(u8.subarray(v.off, v.off + v.size), 1);
        if (r && r.count && r.size >= 15) { ctx.nation = NATIONS[u8[r.off]] || ''; ctx.plate = cpText(u8, r.off + 1, 14); }
        if (dl && dl.count) ctx.download = rt(u8, dl.off);
        if (cur && cur.count) ctx.current = rt(u8, cur.off);
      } else if (base === 2) {
        const dt = first(0x06), od = first(0x05), iwA = first(0x0D), chA = first(0x01);
        if (!dt || !dt.count || !chA) return;
        const iw = [];
        if (iwA) for (let i = 0; i < iwA.count; i++) { if (iwA.size >= 129) iw.push(readIW(u8, iwA.off + i * iwA.size, iwA.size, true)); }
        const changes = [];
        for (let i = 0; i < chA.count; i++) changes.push(u16(u8, chA.off + i * chA.size));
        dayBlocks.push({ date: u32(u8, dt.off), odoMid: od && od.count ? u24(u8, od.off) : 0, iw, changes });
      }
    }

    try {
      while (p + 2 <= n) {
        if (u8[p] !== 0x76 || !isTrep(u8[p + 1])) throw new Error('Tundmatu plokk nihkel ' + p + '.');
        const trep = u8[p + 1]; p += 2;
        if (trep <= 5) { gen = 1; g1(trep); } else { gen = 2; g2(trep); }
      }
    } catch (e) {
      if (!dayBlocks.length) throw new Error('Sõiduki faili ei õnnestunud lugeda: ' + e.message);
      warning = 'Fail on katkenud või osaliselt loetamatu (' + e.message + ') Kasutan seda, mis õnnestus lugeda.';
    }
    if (!dayBlocks.length) throw new Error('Sõiduki failis ei leidnud tegevuste andmeid (TREP Activities). Laadi alla ka tegevusandmed.');

    /* ---- juhtide kaupa tegevused ---- */
    const downloadMs = (ctx.download || ctx.current) ? (ctx.download || ctx.current) * 1000 : 0;
    const drivers = new Map();
    let dropped = 0;
    for (const blk of dayBlocks) {
      const base = Math.floor(blk.date / 86400) * 86400000;
      const dayEnd = Math.min(base + DAY, downloadMs && downloadMs > base ? downloadMs : base + DAY);
      const ch = blk.changes.map(decChange).sort((a, b) => a.min - b.min);
      const slotIv = [[], []];
      for (let k = 0; k < 2; k++) {
        const list = ch.filter((c) => c.slot === k);
        for (let i = 0; i < list.length; i++) {
          const s = base + list[i].min * MIN, e = i + 1 < list.length ? base + list[i + 1].min * MIN : dayEnd;
          if (e > s) slotIv[k].push({ s, e, act: list[i].act });
        }
      }
      for (const r of blk.iw) {
        const ok = r.cardType === 1 && (r.slot === 0 || r.slot === 1) && r.ins > 0 && r.cardNumber.trim().length >= 8;
        if (!ok) { dropped++; continue; }
        const key = r.cardNumber.slice(0, 14);
        let d = drivers.get(key);
        if (!d) { d = { r, segs: [], dist: new Map(), first: 0, last: 0, odoB: 0, odoE: 0 }; drivers.set(key, d); }
        const wdOk = r.wd && r.wd !== 0xFFFFFFFF;
        const ss = Math.max(r.ins * 1000, base);
        const se = Math.min(wdOk ? r.wd * 1000 : dayEnd, dayEnd);
        if (se <= ss) continue;
        for (const iv of slotIv[r.slot]) {
          const a = Math.max(iv.s, ss), b = Math.min(iv.e, se);
          if (b > a) d.segs.push({ s: a, e: b, act: iv.act, card: true });
        }
        const dk = Math.floor(ss / DAY) * DAY / 1000;
        if (wdOk && r.odoWd >= r.odoIns) d.dist.set(dk, (d.dist.get(dk) || 0) + (r.odoWd - r.odoIns));
        if (!d.first || r.ins < d.first) { d.first = r.ins; d.odoB = r.odoIns; }
        const end = wdOk ? r.wd : Math.floor(dayEnd / 1000);
        if (end > d.last) { d.last = end; d.odoE = wdOk ? r.odoWd : d.odoE; }
        d.r = r;
      }
    }
    if (!drivers.size) throw new Error('Sõiduki failis pole ühtegi juhikaardi kasutust (kaardita sõite ei analüüsi).');

    const models = [];
    for (const [key, d] of drivers) {
      const segs = d.segs.sort((a, b) => a.s - b.s).filter((s, i, arr) => !i || s.s >= arr[i - 1].e - 1);
      const filled = [];
      const midnight = (t) => Math.floor(t / DAY) * DAY;
      for (let i = 0; i < segs.length; i++) {
        const a = segs[i], prev = filled[filled.length - 1];
        const gapFrom = prev ? prev.e : midnight(a.s);
        if (a.s > gapFrom) {
          // kaart väljas: puhkus samal päeval, mitmepäevased augud jäävad "andmed puuduvad"
          const upto = prev ? Math.min(a.s, midnight(prev.e) + DAY) : a.s;
          if (prev && upto > prev.e) filled.push({ s: prev.e, e: upto, act: 0, card: false });
          const from = Math.max(midnight(a.s), prev ? filled[filled.length - 1].e : 0);
          if (a.s > from) filled.push({ s: from, e: a.s, act: 0, card: false });
        }
        filled.push(a);
      }
      const lastSeg = filled[filled.length - 1];
      if (lastSeg) { const eod = Math.min(midnight(lastSeg.e) + DAY, downloadMs && downloadMs > lastSeg.e ? downloadMs : midnight(lastSeg.e) + DAY); if (eod > lastSeg.e) filled.push({ s: lastSeg.e, e: eod, act: 0, card: false }); }
      const days = segmentsToDays(filled);
      for (const [k, v] of days) v.dist = d.dist.get(k) || 0;
      const r = d.r;
      const events = vuEvents.filter((e) => e.begin && e.cards.some((c) => c.slice(0, 14) === key))
        .map((e) => ({ kind: e.kind, code: e.code, begin: e.begin, end: e.end, nation: ctx.nation, plate: ctx.plate }));
      models.push({
        ident: { nation: NATIONS[r.state] || '?', cardNumber: r.cardNumber, authority: '', issued: 0, validFrom: 0, expires: r.expiry, surname: r.surname, firstNames: r.firstNames, birth: '', language: '' },
        days,
        vehicles: [{ odoBegin: d.odoB, odoEnd: d.odoE, first: d.first, last: d.last, nation: ctx.nation, plate: ctx.plate, vin: ctx.vin }],
        events,
        downloadTime: downloadMs ? Math.floor(downloadMs / 1000) : 0,
        gen, source: 'vu', warning: warning || (dropped ? '' : '')
      });
    }
    return models;
  }

  function parseAny(u8, now) {
    if (isVU(u8)) return parseVU(u8, now);
    return [core.parseDDD(u8, now)];
  }
  core.parseAny = parseAny;
  core.parseVU = parseVU;
  core.isVU = isVU;
  if (typeof module !== 'undefined' && module.exports) module.exports = { parseVU, parseAny, isVU };
})(typeof self !== 'undefined' ? self : this);
