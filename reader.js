/* Juhikaardi lugemine USB-lugejaga (CCID, WebUSB). KATSELINE: kirjutatud spetsifikatsiooni järgi, riistvaral testimata.
   Loeb 1. põlvkonna tahhograafi rakenduse failid ja koostab DDD faili (ilma digiallkirjata, analüüsiks). */
(function (root) {
  'use strict';

  const hex = (u, n) => Array.from(u.subarray(0, n || u.length)).map((b) => b.toString(16).padStart(2, '0')).join(' ').toUpperCase();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Failid, mis tavalisse DDD faili kuuluvad. [fid, nimi, kohustuslik, asukoht]
  const FILES = [
    [0x0002, 'ICC', false, 'MF'], [0x0005, 'IC', false, 'MF'],
    [0x0501, 'Rakenduse ID', false, 'DF'], [0x0502, 'Sündmused', false, 'DF'], [0x0503, 'Rikked', false, 'DF'],
    [0x0504, 'Sõidu- ja töötegevused', true, 'DF'], [0x0505, 'Kasutatud sõidukid', false, 'DF'],
    [0x0506, 'Asukohad', false, 'DF'], [0x0507, 'Praegune kasutus', false, 'DF'], [0x0508, 'Kontrollid', false, 'DF'],
    [0x0520, 'Kaardi isikuandmed', true, 'DF'], [0x0521, 'Juhiluba', false, 'DF'], [0x0522, 'Eritingimused', false, 'DF'],
    [0x050E, 'Allalaadimise aeg', false, 'DF']
  ];
  const AID_G1 = [0xFF, 0x54, 0x41, 0x43, 0x48, 0x4F]; // tahhograafi rakendus

  class Ccid {
    constructor(dev, log) { this.dev = dev; this.log = log || function () {}; this.seq = 0; this.features = 0; }

    static supported() { return !!(navigator.usb && navigator.usb.requestDevice); }
    static request() { return navigator.usb.requestDevice({ filters: [{ classCode: 0x0B }] }); }

    async open() {
      const d = this.dev;
      await d.open();
      if (!d.configuration) await d.selectConfiguration(1);
      let found = null;
      for (const itf of d.configuration.interfaces) {
        for (const alt of itf.alternates) { if (alt.interfaceClass === 0x0B) { found = { itf, alt }; break; } }
        if (found) break;
      }
      if (!found) throw new Error('Seade ei paista olevat kiipkaardilugeja (CCID liidest ei leitud).');
      this.ifn = found.itf.interfaceNumber;
      await d.claimInterface(this.ifn);
      if (found.alt.alternateSetting) await d.selectAlternateInterface(this.ifn, found.alt.alternateSetting);
      for (const ep of found.alt.endpoints) {
        if (ep.type !== 'bulk') continue;
        if (ep.direction === 'out') this.epOut = ep.endpointNumber; else this.epIn = ep.endpointNumber;
      }
      if (this.epOut == null || this.epIn == null) throw new Error('Lugeja andmeotspunkte ei leitud.');
      this.log('Lugeja: ' + (d.productName || '?') + ' (' + (d.manufacturerName || '?') + '), liides ' + this.ifn);
      await this.readFeatures();
    }

    async readFeatures() {
      try {
        const r = await this.dev.controlTransferIn({ requestType: 'standard', recipient: 'device', request: 6, value: 0x0200, index: 0 }, 1024);
        const b = new Uint8Array(r.data.buffer);
        let p = 0;
        while (p + 2 <= b.length && b[p] > 0) {
          if (b[p + 1] === 0x21 && b[p] >= 0x36) {
            const dv = new DataView(b.buffer, b.byteOffset + p, b[p]);
            this.features = dv.getUint32(40, true);
            const lvl = this.features & 0x70000;
            this.log('Lugeja tase: ' + (lvl & 0x40000 || lvl & 0x20000 ? 'APDU' : lvl & 0x10000 ? 'TPDU' : 'tegelik tase ' + lvl.toString(16)) + ' (dwFeatures 0x' + this.features.toString(16) + ')');
            return;
          }
          p += b[p];
        }
        this.log('CCID kirjeldajat ei leitud, jätkan vaikeväärtustega.');
      } catch (e) { this.log('Lugeja omaduste lugemine ebaõnnestus: ' + e.message); }
    }

    async readMsg() {
      let buf = new Uint8Array(0);
      for (let i = 0; i < 200; i++) {
        const r = await this.dev.transferIn(this.epIn, 1024);
        if (r.status === 'stall') { await this.dev.clearHalt('in', this.epIn); continue; }
        if (r.status === 'babble') throw new Error('Lugeja saatis liiga palju andmeid.');
        const chunk = new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
        const nb = new Uint8Array(buf.length + chunk.length); nb.set(buf); nb.set(chunk, buf.length); buf = nb;
        if (buf.length >= 10) {
          const len = buf[1] | (buf[2] << 8) | (buf[3] << 16) | (buf[4] << 24);
          if (buf.length >= 10 + len) return { b: buf, data: buf.subarray(10, 10 + len), seq: buf[6] };
        }
      }
      throw new Error('Lugeja vastus jäi poolikuks.');
    }

    async xfer(type, data, p7) {
      const seq = this.seq = (this.seq + 1) & 255;
      const msg = new Uint8Array(10 + data.length);
      msg[0] = type; msg[1] = data.length & 255; msg[2] = (data.length >> 8) & 255; msg[6] = seq; msg[7] = p7 || 0;
      msg.set(data, 10);
      await this.dev.transferOut(this.epOut, msg);
      for (let i = 0; i < 300; i++) {
        const r = await this.readMsg();
        if (r.seq !== seq) continue;
        const st = r.b[7], cmd = st >> 6, icc = st & 3;
        if (cmd === 2) { continue; } // aja pikendus: oota edasi
        if (cmd === 1) {
          if (icc === 2) throw new Error('Lugejas pole kaarti. Sisesta juhikaart kiibiga ülespoole.');
          if (icc === 1) throw new Error('Kaart on lugejas, aga pole sisse lülitatud.');
          throw new Error('Lugeja viga (kood 0x' + r.b[8].toString(16) + ').');
        }
        return r.data;
      }
      throw new Error('Lugeja ei vastanud.');
    }

    async powerOn() {
      try { await this.xfer(0x65, new Uint8Array(0)); } catch (e) { if (/pole kaarti/.test(e.message)) throw e; }
      const atr = await this.xfer(0x62, new Uint8Array(0), 0);
      this.log('ATR: ' + hex(atr));
      return atr;
    }

    async tx(apdu) {
      let cur = Uint8Array.from(apdu), out = [];
      for (let guard = 0; guard < 8; guard++) {
        const r = await this.xfer(0x6F, cur);
        if (r.length < 2) throw new Error('Kaardi vastus on liiga lühike.');
        const sw1 = r[r.length - 2], sw2 = r[r.length - 1], data = r.subarray(0, r.length - 2);
        if (sw1 === 0x6C) { cur = Uint8Array.from([cur[0], cur[1], cur[2], cur[3], sw2]); continue; }
        if (sw1 === 0x61) { out.push(data); cur = Uint8Array.from([0x00, 0xC0, 0x00, 0x00, sw2]); continue; }
        out.push(data);
        const total = out.reduce((n, a) => n + a.length, 0), all = new Uint8Array(total);
        let o = 0; for (const a of out) { all.set(a, o); o += a.length; }
        return { data: all, sw: (sw1 << 8) | sw2 };
      }
      throw new Error('Kaart ei lõpeta vastamist.');
    }

    async selectFid(fid) { return this.tx([0x00, 0xA4, 0x02, 0x0C, 0x02, fid >> 8, fid & 255]); }

    async readSelected() {
      const parts = [];
      let off = 0, le = 0xF0;
      while (off < 0x7FFF) {
        const r = await this.tx([0x00, 0xB0, (off >> 8) & 0x7F, off & 255, le]);
        if (r.sw === 0x9000) {
          if (r.data.length) { parts.push(r.data); off += r.data.length; }
          if (r.data.length < le) break;
        } else if (r.sw === 0x6282) { if (r.data.length) parts.push(r.data); break; }
        else if (r.sw === 0x6B00 || r.sw === 0x6700 || r.sw === 0x6C00 || r.sw === 0x6981 || r.sw === 0x6986) {
          // küsitud rohkem kui faili lõpuni jäänud: proovi väiksema Le-ga
          if (le > 1) { le = le >> 1; continue; }
          break;
        }
        else throw new Error('Faili lugemine ebaõnnestus (SW ' + r.sw.toString(16).toUpperCase() + ' nihkel ' + off + ').');
      }
      const all = new Uint8Array(parts.reduce((n, a) => n + a.length, 0));
      let o = 0; for (const a of parts) { all.set(a, o); o += a.length; }
      return all;
    }

    /* Loeb kogu kaardi. onProgress(i, n, nimi). Tagastab DDD baitid. */
    async readCard(onProgress) {
      await this.powerOn();
      const got = [];
      let inDf = false;
      for (let i = 0; i < FILES.length; i++) {
        const [fid, name, must, where] = FILES[i];
        if (onProgress) onProgress(i, FILES.length, name);
        if (where === 'DF' && !inDf) {
          const s = await this.tx([0x00, 0xA4, 0x04, 0x0C, 0x06].concat(AID_G1));
          this.log('Tahhograafi rakenduse valik: SW ' + s.sw.toString(16).toUpperCase());
          if (s.sw !== 0x9000) throw new Error('See ei paista olevat juhikaart (tahhograafi rakendust ei leitud, SW ' + s.sw.toString(16).toUpperCase() + ').');
          inDf = true;
        }
        try {
          const s = await this.selectFid(fid);
          if (s.sw !== 0x9000) {
            this.log(name + ' (' + fid.toString(16) + '): valik SW ' + s.sw.toString(16).toUpperCase());
            if (must) throw new Error('Kohustuslik fail "' + name + '" puudub (SW ' + s.sw.toString(16).toUpperCase() + ').');
            continue;
          }
          const data = await this.readSelected();
          this.log(name + ' (' + fid.toString(16).toUpperCase().padStart(4, '0') + '): ' + data.length + ' baiti');
          got.push([fid, data]);
        } catch (e) {
          if (must) throw e;
          this.log(name + ' jäeti vahele: ' + e.message);
        }
        await sleep(0);
      }
      if (onProgress) onProgress(FILES.length, FILES.length, 'Valmis');
      const size = got.reduce((n, g) => n + 5 + g[1].length, 0), out = new Uint8Array(size);
      let p = 0;
      for (const [fid, data] of got) {
        out[p++] = fid >> 8; out[p++] = fid & 255; out[p++] = 0; out[p++] = data.length >> 8; out[p++] = data.length & 255;
        out.set(data, p); p += data.length;
      }
      return out;
    }

    async close() { try { await this.dev.releaseInterface(this.ifn); await this.dev.close(); } catch (e) { /* ignoreeri */ } }
  }

  root.TachoReader = { Ccid, FILES };
})(window);
