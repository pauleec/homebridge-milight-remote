'use strict';

const dgram = require('dgram');
const http = require('http');
const os = require('os');

let HapClient = null;
try {
  ({ HapClient } = require('@homebridge/hap-client'));
} catch (_) {}

function detectLanIp() {
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const iface of (list || [])) {
      if (iface.family === 'IPv4' && !iface.internal) return iface.address;
    }
  }
  return '127.0.0.1';
}

// Lightweight zero-dep mDNS `_hap._tcp.local` LAN probe: finds BOTH Homebridge Child Bridges
// AND native Apple HomeKit LAN devices (Eve, Meross, Aqara, Nanoleaf, HomePod/AppleTV accessories)
// that are paired directly to Apple Home (`sf=0`) and NOT registered in Homebridge yet!
function scanLanMdnsHapAccessories(timeoutMs = 1350) {
  return new Promise((resolve) => {
    const found = new Map();
    let sock;
    try {
      sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    } catch (_) {
      return resolve([]);
    }

    const parseDnsName = (buf, offset) => {
      const labels = [];
      let pos = offset, jumped = false, nextOffset = offset, safety = 0;
      while (pos < buf.length && safety++ < 40) {
        const len = buf[pos];
        if (len === 0) {
          if (!jumped) nextOffset = pos + 1;
          break;
        }
        if ((len & 0xc0) === 0xc0) {
          if (!jumped) nextOffset = pos + 2;
          pos = ((len & 0x3f) << 8) | buf[pos + 1];
          jumped = true;
          continue;
        }
        pos++;
        labels.push(buf.subarray(pos, pos + len).toString('utf8'));
        pos += len;
      }
      return { name: labels.join('.'), nextOffset: jumped ? nextOffset : pos + 1 };
    };

    sock.on('message', (msg, rinfo) => {
      try {
        if (msg.length < 12) return;
        const qd = msg.readUInt16BE(4);
        const an = msg.readUInt16BE(6) + msg.readUInt16BE(8) + msg.readUInt16BE(10);
        let off = 12;
        for (let i = 0; i < qd && off < msg.length; i++) {
          off = parseDnsName(msg, off).nextOffset + 4;
        }
        const recs = [];
        for (let i = 0; i < an && off + 10 <= msg.length; i++) {
          const nm = parseDnsName(msg, off);
          off = nm.nextOffset;
          if (off + 10 > msg.length) break;
          const rtype = msg.readUInt16BE(off);
          const rdlen = msg.readUInt16BE(off + 8);
          off += 10;
          const rdata = msg.subarray(off, off + rdlen);
          off += rdlen;
          recs.push({ name: nm.name, rtype, rdata, ip: rinfo.address });
        }
        let srvPort = null, instName = '', txtMap = {};
        for (const r of recs) {
          if (r.name.includes('_hap._tcp')) {
            if (!instName && r.name !== '_hap._tcp.local') {
              instName = r.name.replace(/\._hap\._tcp\.local$/i, '');
            }
            if (r.rtype === 33 && r.rdata.length >= 6) {
              srvPort = r.rdata.readUInt16BE(4);
            } else if (r.rtype === 16) {
              let p = 0;
              while (p < r.rdata.length) {
                const l = r.rdata[p++];
                const kv = r.rdata.subarray(p, p + l).toString('utf8');
                p += l;
                const eq = kv.indexOf('=');
                if (eq > 0) txtMap[kv.slice(0, eq).toLowerCase()] = kv.slice(eq + 1);
              }
            }
          }
        }
        if (instName || txtMap.md || srvPort) {
          const id = (txtMap.id || `${rinfo.address}:${srvPort || 0}`).toUpperCase();
          const prev = found.get(id) || {};
          found.set(id, {
            id,
            name: instName || txtMap.md || prev.name || `HomeKit (${rinfo.address})`,
            model: txtMap.md || prev.model || 'HomeKit Accessory',
            ip: rinfo.address,
            port: srvPort || prev.port || 0,
            paired: (txtMap.sf !== undefined) ? (txtMap.sf === '0') : Boolean(prev.paired),
            categoryId: Number(txtMap.ci || prev.categoryId || 0),
          });
        }
      } catch (_) {}
    });

    sock.on('error', () => {});
    sock.bind(0, () => {
      try {
        // DNS-SD PTR query for `_hap._tcp.local`
        const q = Buffer.from([
          0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
          0x04, 0x5f, 0x68, 0x61, 0x70, 0x04, 0x5f, 0x74, 0x63, 0x70, 0x05, 0x6c, 0x6f, 0x63, 0x61, 0x6c, 0x00,
          0x00, 0x0c, 0x00, 0x01
        ]);
        sock.send(q, 0, q.length, 5353, '224.0.0.251');
      } catch (_) {}
    });

    setTimeout(() => {
      try { sock.close(); } catch (_) {}
      resolve(Array.from(found.values()));
    }, timeoutMs);
  });
}

function fetchHapAccessoriesHttp(host, port, pin, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const req = http.request(
      { hostname: host, port, path: '/accessories', method: 'GET', timeout: timeoutMs, headers: { authorization: pin } },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return resolve(null);
        }
        let b = '';
        res.on('data', (c) => (b += c));
        res.on('end', () => {
          try {
            const j = JSON.parse(b);
            resolve(Array.isArray(j.accessories) ? j.accessories : null);
          } catch (_) {
            resolve(null);
          }
        });
      }
    );
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.end();
  });
}

function classifyEcosystemSource(serial, mfr, bridgeName) {
  const sn = String(serial || '').toUpperCase();
  const mf = String(mfr || '');
  const bn = String(bridgeName || '');
  if (sn.startsWith('ALX-IN-') || /AlexaDuplex|Amazon Alexa/i.test(mf)) {
    return { source: 'alexa_duplex', badge: 'Alexa ASH' };
  }
  if (sn.startsWith('GSH-IN-') || /Google Smart Home|Google Nest|GshDuplex/i.test(mf)) {
    return { source: 'gsh_duplex', badge: 'Google GSH' };
  }
  if (sn.startsWith('TWIN-') || /VirtualSmartWorld|3D Sandbox|3D Twin/i.test(`${mf} ${bn}`)) {
    return { source: 'sandbox_3d', badge: '3D Sandbox' };
  }
  if (/homekit-control|hap-controller|Apple|Eve|Nanoleaf|Aqara|Meross/i.test(mf) && !sn.startsWith('MLS')) {
    return { source: 'homekit_lan', badge: 'HomeKit LAN' };
  }
  if (sn.startsWith('MLS-') || sn.startsWith('MLSG-')) {
    return { source: 'milight_hub', badge: 'Mi-Light Hub' };
  }
  return { source: 'homebridge_native', badge: 'Native HB' };
}


function buildNormalizedControlsForHap(d) {
  const ctrls = [];
  const k = d.kind;
  if (k === 'lock') {
    ctrls.push({ id: 'lock_toggle', label: 'Lock / Unlock Toggle', type: 'binary', actions: ['toggle', 'lock', 'unlock'] });
  } else if (k === 'garage') {
    ctrls.push({ id: 'door_toggle', label: 'Open / Close Door', type: 'binary', actions: ['toggle', 'open', 'close'] });
  } else if (k === 'security') {
    ctrls.push({ id: 'alarm_mode', label: 'Security Mode', type: 'enum', options: ['Stay', 'Away', 'Night', 'Disarm'] });
  } else if (k === 'thermostat' || k === 'heater_cooler') {
    ctrls.push({ id: 'target_temp', label: 'Target Temperature', type: 'range', min: 16, max: 30, step: 1, unit: '°C', defaultSteps: 5, defaultPreset: 21 });
    ctrls.push({ id: 'hvac_mode', label: 'HVAC Mode Cycle (Cool/Heat/Auto)', type: 'enum', options: ['Off', 'Heat', 'Cool', 'Auto'] });
    ctrls.push({ id: 'power', label: 'Power On / Off', type: 'binary', actions: ['toggle', 'on', 'off'] });
  } else if (k === 'fan' || k === 'purifier') {
    if (d.rotIid) {
      ctrls.push({ id: 'speed', label: k === 'fan' ? 'Fan Speed (6-Speed / %)' : 'Airflow Speed', type: 'range', min: 0, max: 100, step: 17, unit: '%', defaultSteps: 6, defaultPreset: 50 });
    }
    if (d.swingIid) ctrls.push({ id: 'oscillate', label: 'Oscillation / Swing', type: 'binary', actions: ['toggle'] });
    if (d.purStateIid) ctrls.push({ id: 'auto_mode', label: 'Auto / Manual Purify Mode', type: 'binary', actions: ['toggle'] });
    ctrls.push({ id: 'power', label: 'Power On / Off', type: 'binary', actions: ['toggle', 'on', 'off'] });
  } else if (k === 'humidifier') {
    ctrls.push({ id: 'humidity', label: 'Target Humidity', type: 'range', min: 30, max: 80, step: 10, unit: '%', defaultSteps: 5, defaultPreset: 55 });
    ctrls.push({ id: 'power', label: 'Power On / Off', type: 'binary', actions: ['toggle', 'on', 'off'] });
  } else if (k === 'cover') {
    ctrls.push({ id: 'position', label: 'Open Position', type: 'range', min: 0, max: 100, step: 25, unit: '%', defaultSteps: 4, defaultPreset: 50 });
    ctrls.push({ id: 'cover_toggle', label: 'Open / Close Toggle', type: 'binary', actions: ['toggle', 'open', 'close'] });
  } else if (k === 'tv') {
    ctrls.push({ id: 'power', label: 'TV Power', type: 'binary', actions: ['toggle', 'on', 'off'] });
    if (d.tvInputIid) ctrls.push({ id: 'input_cycle', label: 'Cycle HDMI / App Source', type: 'enum', options: ['HDMI 1', 'HDMI 2', 'Apple TV', 'Streaming'] });
  } else if (k === 'light') {
    if (d.briIid) ctrls.push({ id: 'brightness', label: 'Brightness Level', type: 'range', min: 0, max: 100, step: 20, unit: '%', defaultSteps: 5, defaultPreset: 75 });
    if (d.cctIid) ctrls.push({ id: 'color_temp', label: 'White Warmth (CCT)', type: 'range', min: 2700, max: 6500, step: 750, unit: 'K', defaultSteps: 5, defaultPreset: 4000 });
    if (d.hueIid) ctrls.push({ id: 'hue', label: 'RGB Color Hue', type: 'range', min: 0, max: 360, step: 60, unit: '°', defaultSteps: 6, defaultPreset: 200 });
    ctrls.push({ id: 'power', label: 'Power On / Off', type: 'binary', actions: ['toggle', 'on', 'off'] });
  } else {
    ctrls.push({ id: 'power', label: k === 'valve' ? 'Water Flow On / Off' : 'Power On / Off', type: 'binary', actions: ['toggle', 'on', 'off'] });
  }
  return ctrls;
}

function classifyCrystalCategory(kind) {
  if (['light', 'cover', 'switch', 'tv'].includes(kind)) return { category: 'lights_shades', rgb: kind === 'cover' ? '139, 92, 246' : (kind === 'tv' ? '168, 85, 247' : '14, 165, 233') };
  if (['thermostat', 'heater_cooler', 'fan', 'purifier', 'humidifier'].includes(kind)) return { category: 'climate_air', rgb: kind === 'fan' ? '20, 184, 166' : '6, 182, 212' };
  return { category: 'locks_safety', rgb: ['lock', 'garage', 'security'].includes(kind) ? '16, 185, 129' : '56, 189, 248' };
}

class UniversalHapBinder {
  constructor(opts = {}) {
    this.getPin = opts.getPin || (() => '031-45-154');
    this.getMainPort = opts.getMainPort || (() => 51826);
    this.getHbConfig = opts.getHbConfig || (() => ({}));
    this.coalesceMs = Number(opts.coalesceMs) || 85;
    this.log = opts.log || console;

    this._pendingWrites = new Map(); // key: "host:port:aid" -> { host, port, pin, chars: Map(iid->val), timer }
    this._runtimeState = new Map();
    this._hapClient = null;
    this._hapClientInstances = [];
  }

  _ensureHapClient(pin) {
    if (!HapClient || this._hapClient) return;
    try {
      this._hapClient = new HapClient({
        pin,
        logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
        config: { debug: false }
      });
      this._hapClient.on('instance-discovered', (inst) => {
        if (!this._hapClientInstances.some((x) => x.ipAddress === inst.ipAddress && x.port === inst.port)) {
          this._hapClientInstances.push(inst);
        }
      });
    } catch (_) {}
  }

  async discoverAllControllableTargets(includeSandboxes = false) {
    const pin = this.getPin();
    const mainPort = this.getMainPort();
    const lanIp = detectLanIp();
    this._ensureHapClient(pin);

    // 1. Gather candidate Homebridge + Child Bridge endpoints + LAN mDNS `_hap._tcp` records
    const mdnsList = await scanLanMdnsHapAccessories(1250);
    const endpoints = new Map();
    const addEp = (host, port, label, idMac = '') => {
      if (!port) return;
      const key = `${host === lanIp ? '127.0.0.1' : host}:${port}`;
      if (!endpoints.has(key)) endpoints.set(key, { host: host === lanIp ? '127.0.0.1' : host, port: Number(port), label, idMac });
    };

    addEp('127.0.0.1', mainPort, 'Main Homebridge');
    for (const inst of this._hapClientInstances) {
      addEp(inst.ipAddress || '127.0.0.1', inst.port, inst.name || 'Child Bridge', inst.username || '');
    }
    for (const m of mdnsList) {
      if (m.port && (m.ip === lanIp || m.ip === '127.0.0.1')) {
        addEp('127.0.0.1', m.port, m.name, m.id);
      }
    }

    // Read known bridge usernames from Homebridge config.json so we distinguish Homebridge bridges from external Apple HomeKit gear
    const hbCfg = this.getHbConfig() || {};
    const knownHbMacs = new Set();
    if (hbCfg.bridge && hbCfg.bridge.username) knownHbMacs.add(String(hbCfg.bridge.username).toUpperCase());
    for (const pl of (hbCfg.platforms || [])) {
      if (pl && pl._bridge && pl._bridge.username) knownHbMacs.add(String(pl._bridge.username).toUpperCase());
    }
    for (const ac of (hbCfg.accessories || [])) {
      if (ac && ac._bridge && ac._bridge.username) knownHbMacs.add(String(ac._bridge.username).toUpperCase());
    }

    // 2. Query `/accessories` across every reachable local/LAN insecure Homebridge & Child Bridge
    const devices = [];
    const bridgedHapHostPorts = new Set();

    await Promise.all(
      Array.from(endpoints.values()).map(async (ep) => {
        const accs = await fetchHapAccessoriesHttp(ep.host, ep.port, pin, 1800);
        if (!accs) return;
        bridgedHapHostPorts.add(`${ep.host}:${ep.port}`);
        for (const acc of accs) {
          let accName = '', serial = '', mfr = '', model = '';
          for (const s of (acc.services || [])) {
            for (const c of (s.characteristics || [])) {
              if (c.description === 'Name' && !accName && typeof c.value === 'string') accName = c.value;
              if (c.description === 'Manufacturer' && typeof c.value === 'string') mfr = c.value;
              if (c.description === 'Model' && typeof c.value === 'string') model = c.value;
              if (c.description === 'Serial Number' && typeof c.value === 'string') serial = c.value;
            }
          }
          const eco = classifyEcosystemSource(serial, mfr, ep.label);
          if (!includeSandboxes && (eco.source === 'sandbox_3d' || (accName && accName.startsWith('[Virtual]')))) {
            continue;
          }

          for (const s of (acc.services || [])) {
            const chars = s.characteristics || [];
            const findC = (desc) => chars.find((c) => c.description === desc);

            const onChar       = findC('On');
            const actChar      = findC('Active');
            const posChar      = findC('Target Position');
            const doorChar     = findC('Target Door State');
            const lockChar     = findC('Lock Target State');
            const secChar      = findC('Security System Target State');
            const curPosChar   = findC('Current Position');
            const tiltChar     = findC('Target Horizontal Tilt Angle') || findC('Target Vertical Tilt Angle') || findC('Current Horizontal Tilt Angle') || findC('Current Vertical Tilt Angle');
            const curTiltChar  = findC('Current Horizontal Tilt Angle') || findC('Current Vertical Tilt Angle');
            const holdPosChar  = findC('Hold Position');
            const briChar      = findC('Brightness');
            const hueChar      = findC('Hue');
            const satChar      = findC('Saturation');
            const cctChar      = findC('Color Temperature');
            const rotChar      = findC('Rotation Speed');
            const rotDirChar   = findC('Rotation Direction');
            const swingChar    = findC('Swing Mode');
            const thModeChar   = findC('Target Heating Cooling State');
            const thCurModeChar = findC('Current Heating Cooling State');
            const thTempChar   = findC('Target Temperature');
            const curTempChar  = findC('Current Temperature');
            const curHumChar   = findC('Current Relative Humidity');
            const hcStateChar  = findC('Target Heater Cooler State');
            const hcCurStateChar = findC('Current Heater Cooler State');
            const coolThrChar  = findC('Cooling Threshold Temperature');
            const heatThrChar  = findC('Heating Threshold Temperature');
            const purStateChar = findC('Target Air Purifier State');
            const humThrChar   = findC('Relative Humidity Humidifier Threshold');
            const inUseChar    = findC('In Use');
            const tvInputChar  = findC('Active Identifier');

            const controllable = (
              onChar || actChar || posChar || doorChar || lockChar || secChar || thTempChar || hcStateChar
            );
            if (!controllable) continue;

            const sName = findC('Configured Name') || findC('Name');
            const label = (sName && sName.value) ? String(sName.value) : (accName || `Accessory ${acc.aid}`);
            if (['Learn', 'Scan Frequency', 'Alexa', 'ProtocolInformation'].includes(label)) continue;

            let kind = 'switch';
            if (lockChar) kind = 'lock';
            else if (doorChar) kind = 'garage';
            else if (secChar) kind = 'security';
            else if (thTempChar && thModeChar) kind = 'thermostat';
            else if (actChar && (hcStateChar || coolThrChar || heatThrChar)) kind = 'heater_cooler';
            else if (actChar && purStateChar) kind = 'purifier';
            else if (actChar && humThrChar) kind = 'humidifier';
            else if (actChar && inUseChar && !rotChar) kind = 'valve';
            else if (actChar && tvInputChar) kind = 'tv';
            else if (actChar && rotChar) kind = 'fan';
            else if (posChar) kind = 'cover';
            else if (briChar || hueChar || cctChar) kind = 'light';

            const covSupFeat = kind === 'cover'
              ? ((posChar ? (1 | 2 | 4) : (1 | 2)) | (holdPosChar ? 8 : 0) | (tiltChar ? 128 : 0))
              : undefined;
            const covCurPos = (kind === 'cover' && curPosChar && curPosChar.value !== undefined && curPosChar.value !== null) ? Number(curPosChar.value) : ((kind === 'cover' && posChar && posChar.value !== undefined && posChar.value !== null) ? Number(posChar.value) : undefined);
            const covCurTilt = (kind === 'cover' && curTiltChar && curTiltChar.value !== undefined && curTiltChar.value !== null) ? Number(curTiltChar.value) : undefined;
            const fanSupFeat = kind === 'fan'
              ? ((rotChar ? 1 : 0) | (swingChar ? 2 : 0) | (rotDirChar ? 4 : 0))
              : undefined;
            const rotMinStep = (rotChar && Number(rotChar.minStep) > 0) ? Number(rotChar.minStep) : undefined;
            const lightColorModes = kind === 'light'
              ? (() => {
                  const cm = [];
                  if (hueChar || satChar) cm.push('hs');
                  if (cctChar) cm.push('color_temp');
                  if (!cm.length && briChar) cm.push('brightness');
                  if (!cm.length) cm.push('onoff');
                  return cm;
                })()
              : undefined;
            const lightMinK = (cctChar && Number(cctChar.maxValue) > 0) ? Math.round(1000000 / Number(cctChar.maxValue)) : undefined;
            const lightMaxK = (cctChar && Number(cctChar.minValue) > 0) ? Math.round(1000000 / Number(cctChar.minValue)) : undefined;
            const isClimateKind = (kind === 'thermostat' || kind === 'heater_cooler');
            const climateModes = isClimateKind
              ? (() => {
                  if (kind === 'thermostat') {
                    const vv = (thModeChar && Array.isArray(thModeChar.validValues)) ? thModeChar.validValues : null;
                    if (vv && vv.length) {
                      const mMap = { 0: 'off', 1: 'heat', 2: 'cool', 3: 'auto' };
                      return vv.map((n) => mMap[Number(n)]).filter(Boolean);
                    }
                    return ['off', 'cool', 'heat', 'auto'];
                  }
                  const vvHc = (hcStateChar && Array.isArray(hcStateChar.validValues)) ? hcStateChar.validValues : null;
                  const outModes = ['off'];
                  if (vvHc && vvHc.length) {
                    const hcMap = { 0: 'auto', 1: 'heat', 2: 'cool' };
                    vvHc.forEach((n) => {
                      const nm = hcMap[Number(n)];
                      if (nm && !outModes.includes(nm)) outModes.push(nm);
                    });
                    return outModes;
                  }
                  return ['off', 'cool', 'heat', 'auto'];
                })()
              : undefined;
            const thRefChar = thTempChar || coolThrChar || heatThrChar;
            const climateMinT = (thRefChar && Number.isFinite(Number(thRefChar.minValue))) ? Number(thRefChar.minValue) : (isClimateKind ? 16 : undefined);
            const climateMaxT = (thRefChar && Number.isFinite(Number(thRefChar.maxValue))) ? Number(thRefChar.maxValue) : (isClimateKind ? 30 : undefined);
            const climateStep = (thRefChar && Number(thRefChar.minStep) > 0) ? Number(thRefChar.minStep) : (isClimateKind ? 1 : undefined);
            const climateCurTemp = (isClimateKind && curTempChar && Number.isFinite(Number(curTempChar.value))) ? Number(curTempChar.value) : undefined;
            const climateHum = (isClimateKind && curHumChar && Number.isFinite(Number(curHumChar.value))) ? Number(curHumChar.value) : undefined;
            let climateMode;
            let climateTargetTemp;
            let climateAction;
            let climateFanModes;
            let climateFanMode;
            let climateSwingModes;
            let climateSwingMode;
            if (kind === 'thermostat') {
              const tMap = { 0: 'off', 1: 'heat', 2: 'cool', 3: 'auto' };
              const cMap = { 0: 'idle', 1: 'heating', 2: 'cooling' };
              climateMode = tMap[Number(thModeChar?.value ?? 0)] || 'off';
              climateAction = cMap[Number(thCurModeChar?.value ?? 0)] || 'idle';
              climateTargetTemp = (thTempChar && Number.isFinite(Number(thTempChar.value))) ? Number(thTempChar.value) : 22;
            } else if (kind === 'heater_cooler') {
              const isAct = Number(actChar?.value ?? 0) === 1;
              const hcTgt = Number(hcStateChar?.value ?? 2);
              const hcMap = { 0: 'auto', 1: 'heat', 2: 'cool' };
              const hcActMap = { 0: 'idle', 1: 'idle', 2: 'heating', 3: 'cooling' };
              climateMode = isAct ? (hcMap[hcTgt] || 'cool') : 'off';
              climateAction = isAct ? (hcActMap[Number(hcCurStateChar?.value ?? 0)] || 'idle') : 'off';
              const coolV = (coolThrChar && Number.isFinite(Number(coolThrChar.value))) ? Number(coolThrChar.value) : null;
              const heatV = (heatThrChar && Number.isFinite(Number(heatThrChar.value))) ? Number(heatThrChar.value) : null;
              climateTargetTemp = (climateMode === 'heat' ? (heatV ?? coolV) : (coolV ?? heatV)) ?? 22;
              if (rotChar) {
                climateFanModes = ['auto', 'low', 'medium', 'high'];
                const rv = Number(rotChar.value ?? 0);
                climateFanMode = rv <= 0 ? 'auto' : (rv <= 40 ? 'low' : (rv <= 75 ? 'medium' : 'high'));
              }
              if (swingChar) {
                climateSwingModes = ['off', 'on'];
                climateSwingMode = Number(swingChar.value ?? 0) === 1 ? 'on' : 'off';
              }
            }
            const liveOn = onChar ? Boolean(onChar.value) : (actChar ? Number(actChar.value) === 1 : undefined);
            const liveBri = briChar && Number.isFinite(Number(briChar.value)) ? Number(briChar.value) : undefined;
            const liveRot = rotChar && Number.isFinite(Number(rotChar.value)) ? Number(rotChar.value) : undefined;
            const liveLocked = lockChar ? Number(lockChar.value) === 1 : undefined;
            const hapAttrs = {
              ...(covSupFeat !== undefined ? { supported_features: covSupFeat } : {}),
              ...(fanSupFeat !== undefined ? { supported_features: fanSupFeat } : {}),
              ...(rotMinStep !== undefined ? { percentage_step: rotMinStep } : {}),
              ...(covCurPos !== undefined ? { current_position: covCurPos } : {}),
              ...(covCurTilt !== undefined ? { current_tilt_position: covCurTilt } : {}),
              ...(lightColorModes ? { supported_color_modes: lightColorModes } : {}),
              ...(lightMinK !== undefined ? { min_color_temp_kelvin: lightMinK } : {}),
              ...(lightMaxK !== undefined ? { max_color_temp_kelvin: lightMaxK } : {}),
              ...(climateModes ? { hvac_modes: climateModes } : {}),
              ...(climateMinT !== undefined ? { min_temp: climateMinT } : {}),
              ...(climateMaxT !== undefined ? { max_temp: climateMaxT } : {}),
              ...(climateStep !== undefined ? { target_temp_step: climateStep } : {}),
              ...(climateCurTemp !== undefined ? { current_temperature: climateCurTemp } : {}),
              ...(climateTargetTemp !== undefined ? { temperature: climateTargetTemp } : {}),
              ...(climateHum !== undefined ? { current_humidity: climateHum } : {}),
              ...(climateAction ? { hvac_action: climateAction } : {}),
              ...(climateFanModes ? { fan_modes: climateFanModes, fan_mode: climateFanMode } : {}),
              ...(climateSwingModes ? { swing_modes: climateSwingModes, swing_mode: climateSwingMode } : {}),
            };
            devices.push({
              key: `${ep.host}:${ep.port}:${acc.aid}:${s.iid}`,
              host: ep.host,
              port: ep.port,
              bridgeName: ep.label,
              aid: acc.aid,
              iid: s.iid,
              name: label,
              manufacturer: mfr,
              model,
              serial,
              kind,
              ...(isClimateKind ? { hapKind: kind, state: climateMode, hvac_mode: climateMode, current_temperature: climateCurTemp, temperature: climateTargetTemp, hvac_action: climateAction, ...(climateHum !== undefined ? { humidity: climateHum } : {}), ...(climateFanModes ? { fan_modes: climateFanModes, fan_mode: climateFanMode } : {}), ...(climateSwingModes ? { swing_modes: climateSwingModes, swing_mode: climateSwingMode } : {}) } : {}),
              ...(liveOn !== undefined && !isClimateKind ? { isOn: liveOn, state: liveOn ? 'on' : 'off' } : {}),
              ...(liveBri !== undefined ? { brightnessPct: liveBri, brightness: Math.round((liveBri / 100) * 255) } : {}),
              ...(liveRot !== undefined && !isClimateKind ? { percentage: liveRot, speed: liveRot } : {}),
              ...(liveLocked !== undefined ? { locked: liveLocked, state: liveLocked ? 'locked' : 'unlocked' } : {}),
              ...(covSupFeat !== undefined ? { supported_features: covSupFeat } : {}),
              ...(fanSupFeat !== undefined ? { supported_features: fanSupFeat, fanSupportedFeatures: fanSupFeat } : {}),
              ...(rotChar ? { rotMin: Number(rotChar.minValue ?? 0), rotMax: Number(rotChar.maxValue ?? 100), ...(rotMinStep !== undefined ? { rotMinStep, percentage_step: rotMinStep } : {}) } : {}),
              ...(covCurPos !== undefined ? { current_position: covCurPos } : {}),
              ...(covCurTilt !== undefined ? { current_tilt_position: covCurTilt } : {}),
              ...(lightColorModes ? { supported_color_modes: lightColorModes } : {}),
              ...(lightMinK !== undefined ? { min_color_temp_kelvin: lightMinK } : {}),
              ...(lightMaxK !== undefined ? { max_color_temp_kelvin: lightMaxK } : {}),
              ...(climateModes ? { hvac_modes: climateModes } : {}),
              ...(climateMinT !== undefined ? { min_temp: climateMinT } : {}),
              ...(climateMaxT !== undefined ? { max_temp: climateMaxT } : {}),
              ...(climateStep !== undefined ? { target_temp_step: climateStep } : {}),
              attributes: hapAttrs,
              source: eco.source,
              sourceBadge: eco.badge,
              isAlexaInbound: eco.source === 'alexa_duplex',
              isGshInbound: eco.source === 'gsh_duplex',
              onIid: onChar?.iid || null,
              actIid: actChar?.iid || null,
              posIid: posChar?.iid || null,
              doorIid: doorChar?.iid || null,
              lockIid: lockChar?.iid || null,
              secIid: secChar?.iid || null,
              briIid: briChar?.iid || null,
              hueIid: hueChar?.iid || null,
              satIid: satChar?.iid || null,
              cctIid: cctChar?.iid || null,
              rotIid: rotChar?.iid || null,
              rotDirIid: rotDirChar?.iid || null,
              swingIid: swingChar?.iid || null,
              thModeIid: thModeChar?.iid || null,
              thTempIid: thTempChar?.iid || null,
              hcStateIid: hcStateChar?.iid || null,
              coolThrIid: coolThrChar?.iid || null,
              heatThrIid: heatThrChar?.iid || null,
              purStateIid: purStateChar?.iid || null,
              humThrIid: humThrChar?.iid || null,
              tvInputIid: tvInputChar?.iid || null,
            });
          }
        }
      })
    );

    // 3. Identify external native Apple HomeKit accessories discovered on the LAN that are NOT bridged in Homebridge
    const externalHomeKitLan = mdnsList.filter((m) => {
      if (knownHbMacs.has(m.id)) return false;
      const normHost = (m.ip === lanIp) ? '127.0.0.1' : m.ip;
      if (bridgedHapHostPorts.has(`${normHost}:${m.port}`)) return false;
      return true;
    });

    devices.sort((a, b) => a.name.localeCompare(b.name));
    return { devices, externalHomeKitLan };
  }

  queueHapWrite(host, port, aid, chList) {
    if (!Array.isArray(chList) || chList.length === 0) return;
    const h = host || '127.0.0.1';
    const p = Number(port) || this.getMainPort();
    const pin = this.getPin();
    const key = `${h}:${p}:${aid}`;

    let entry = this._pendingWrites.get(key);
    if (!entry) {
      entry = { host: h, port: p, pin, aid: Number(aid), chars: new Map(), timer: null };
      this._pendingWrites.set(key, entry);
    }
    for (const c of chList) {
      entry.chars.set(Number(c.iid), c.value);
    }
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      this._pendingWrites.delete(key);
      const characteristics = Array.from(entry.chars.entries()).map(([iid, value]) => ({
        aid: entry.aid,
        iid,
        value
      }));
      const body = JSON.stringify({ characteristics });
      const req = http.request(
        {
          hostname: entry.host,
          port: entry.port,
          path: '/characteristics',
          method: 'PUT',
          timeout: 2500,
          headers: {
            authorization: entry.pin,
            'Content-Type': 'application/json',
            Connection: 'close',
            'Content-Length': Buffer.byteLength(body)
          }
        },
        (r) => r.resume()
      );
      req.on('error', () => {});
      req.write(body);
      req.end();
    }, this.coalesceMs);
  }

  executeHapTarget(ht, operation, incomingAct, pct, deg, ruleSpec = null) {
    if (ruleSpec && typeof pct === 'number' && ruleSpec.behaviorMode === 'slider_range' && ruleSpec.minVal !== undefined && ruleSpec.maxVal !== undefined) { const lo = Number(ruleSpec.minVal), hi = Number(ruleSpec.maxVal); pct = Math.round(lo + (Math.max(0, Math.min(100, pct)) / 100) * (hi - lo)); }
    if (ruleSpec && ruleSpec.behaviorMode === 'preset_jump' && ruleSpec.presetVal !== undefined) { pct = Number(ruleSpec.presetVal); }
    if (!ht || !ht.aid) return;
    const aid = Number(ht.aid);
    const mode = operation || 'follow';
    const act = String(incomingAct || 'on').toLowerCase();
    const stKey = `${ht.host || '127.0.0.1'}:${ht.port || this.getMainPort()}:${aid}`;
    const st = this._runtimeState.get(stKey) || {
      speed: 55, swing: 0, thMode: 2, tempC: 21, hcState: 2, purAuto: 1, secState: 3, tvInput: 1, locked: 1, doorClosed: 1
    };
    this._runtimeState.set(stKey, st);

    const isOffCmd = (mode === 'close' || act === 'off' || act === 'zone_off');
    const isNightCmd = (act === 'night_mode' || act === 'off_hold');
    const isStepUp = ['ring_bri_up', 'ring_cct_plus', 'brightness_up', 'temperature_down'].includes(act);
    const isStepDown = ['ring_bri_down', 'ring_cct_minus', 'brightness_down', 'temperature_up'].includes(act);
    const isAnalog = ['brightness', 'slider', 'kelvin', 'color_temp', 'saturation', 'temperature', 'hue'].includes(act);
    const ch = [];

    if (ht.lockIid) {
      // LockMechanism: OFF / Night = Lock (1), ON = Unlock (0), Toggle on M/S+
      const targetLock = isOffCmd || isNightCmd ? 1 : (mode === 'open' || act === 'on' ? 0 : (st.locked ? 0 : 1));
      st.locked = targetLock;
      ch.push({ iid: ht.lockIid, value: targetLock });
    } else if (ht.doorIid) {
      // GarageDoorOpener: 0 = Open, 1 = Closed
      const targetClosed = (isOffCmd || isNightCmd || (isAnalog && pct < 15)) ? 1 : ((mode === 'open' || act === 'on' || (isAnalog && pct >= 15)) ? 0 : (st.doorClosed ? 0 : 1));
      st.doorClosed = targetClosed;
      ch.push({ iid: ht.doorIid, value: targetClosed });
    } else if (ht.secIid) {
      // SecuritySystem: 0=Stay, 1=Away, 2=Night, 3=Disarm
      if (isOffCmd) st.secState = 3;
      else if (isNightCmd) st.secState = 2;
      else if (act === 'mode' || act === 'mode_speed_up') st.secState = (st.secState + 1) % 4;
      else st.secState = 0;
      ch.push({ iid: ht.secIid, value: st.secState });
    } else if (ht.thTempIid && ht.thModeIid) {
      // Thermostat (Nest SDM / Gree AC)
      const tMin = Number.isFinite(Number(ht.min_temp)) ? Number(ht.min_temp) : 16;
      const tMax = Number.isFinite(Number(ht.max_temp)) ? Number(ht.max_temp) : 30;
      const explicitMode = (ruleSpec && ruleSpec.hvacMode) ? String(ruleSpec.hvacMode).toLowerCase() : null;
      const explicitTemp = (ruleSpec && ruleSpec.temperature !== undefined && Number.isFinite(Number(ruleSpec.temperature))) ? Number(ruleSpec.temperature) : null;
      if (act === 'set_hvac_mode' && explicitMode) {
        const mMap = { off: 0, heat: 1, cool: 2, auto: 3, heat_cool: 3 };
        const code = mMap[explicitMode] !== undefined ? mMap[explicitMode] : 2;
        st.thMode = code;
        ch.push({ iid: ht.thModeIid, value: code });
      } else if (act === 'set_temperature' && explicitTemp !== null) {
        st.tempC = Math.max(tMin, Math.min(tMax, explicitTemp));
        if (explicitMode && explicitMode !== 'off') {
          const mMap = { heat: 1, cool: 2, auto: 3, heat_cool: 3 };
          if (mMap[explicitMode] !== undefined) st.thMode = mMap[explicitMode];
        }
        ch.push({ iid: ht.thTempIid, value: st.tempC });
      } else if (isOffCmd) {
        st.thMode = 0;
        ch.push({ iid: ht.thModeIid, value: 0 });
      } else if (act === 'mode' || act === 'mode_speed_up' || act === 'mode_speed_down') {
        st.thMode = st.thMode === 2 ? 1 : (st.thMode === 1 ? 3 : 2);
        ch.push({ iid: ht.thModeIid, value: st.thMode });
      } else if (isStepUp || isStepDown) {
        st.tempC = Math.max(tMin, Math.min(tMax, (Number(st.tempC) || 21) + (isStepUp ? 1 : -1)));
        ch.push({ iid: ht.thModeIid, value: st.thMode || 2 });
        ch.push({ iid: ht.thTempIid, value: st.tempC });
      } else if (isAnalog || act === 'hue') {
        const effPct = act === 'hue' ? Math.round((deg / 360) * 100) : pct;
        st.tempC = Math.max(tMin, Math.min(tMax, Math.round(tMin + (effPct / 100) * (tMax - tMin))));
        ch.push({ iid: ht.thModeIid, value: st.thMode || 2 });
        ch.push({ iid: ht.thTempIid, value: st.tempC });
      } else if (isNightCmd) {
        ch.push({ iid: ht.thModeIid, value: st.thMode || 2 });
        ch.push({ iid: ht.thTempIid, value: 20 });
      } else {
        ch.push({ iid: ht.thModeIid, value: st.thMode || 2 });
      }
    } else if (ht.actIid && (ht.hcStateIid || ht.coolThrIid || ht.heatThrIid)) {
      // HeaterCooler Split AC
      const tMin = Number.isFinite(Number(ht.min_temp)) ? Number(ht.min_temp) : 16;
      const tMax = Number.isFinite(Number(ht.max_temp)) ? Number(ht.max_temp) : 30;
      const explicitMode = (ruleSpec && ruleSpec.hvacMode) ? String(ruleSpec.hvacMode).toLowerCase() : null;
      const explicitTemp = (ruleSpec && ruleSpec.temperature !== undefined && Number.isFinite(Number(ruleSpec.temperature))) ? Number(ruleSpec.temperature) : null;
      const explicitFan = (ruleSpec && ruleSpec.fanMode) ? String(ruleSpec.fanMode).toLowerCase() : null;
      const explicitSwing = (ruleSpec && ruleSpec.swingMode) ? String(ruleSpec.swingMode).toLowerCase() : null;
      if (act === 'set_hvac_mode' && explicitMode) {
        if (explicitMode === 'off') {
          ch.push({ iid: ht.actIid, value: 0 });
        } else {
          const hcMap = { auto: 0, heat_cool: 0, heat: 1, cool: 2 };
          st.hcState = hcMap[explicitMode] !== undefined ? hcMap[explicitMode] : 2;
          ch.push({ iid: ht.actIid, value: 1 });
          if (ht.hcStateIid) ch.push({ iid: ht.hcStateIid, value: st.hcState });
        }
      } else if (act === 'set_temperature' && explicitTemp !== null) {
        const t = Math.max(tMin, Math.min(tMax, explicitTemp));
        st.tempC = t;
        ch.push({ iid: ht.actIid, value: 1 });
        if (ht.coolThrIid && (st.hcState === 2 || st.hcState === 0 || !ht.heatThrIid)) ch.push({ iid: ht.coolThrIid, value: t });
        if (ht.heatThrIid && (st.hcState === 1 || st.hcState === 0 || !ht.coolThrIid)) ch.push({ iid: ht.heatThrIid, value: t });
      } else if (act === 'set_fan_mode' && explicitFan && ht.rotIid) {
        const fMap = { auto: 0, low: 33, medium: 66, med: 66, high: 100 };
        const rv = fMap[explicitFan] !== undefined ? fMap[explicitFan] : (Number.isFinite(Number(explicitFan)) ? Math.max(0, Math.min(100, Number(explicitFan))) : 50);
        st.speed = rv;
        ch.push({ iid: ht.actIid, value: 1 });
        ch.push({ iid: ht.rotIid, value: rv });
      } else if (act === 'set_swing_mode' && explicitSwing && ht.swingIid) {
        const sv = /^(off|0|false)$/i.test(explicitSwing) ? 0 : 1;
        st.swing = sv;
        ch.push({ iid: ht.swingIid, value: sv });
      } else if (isOffCmd) {
        ch.push({ iid: ht.actIid, value: 0 });
      } else {
        ch.push({ iid: ht.actIid, value: 1 });
        if (act === 'mode' && ht.hcStateIid) {
          st.hcState = st.hcState === 2 ? 1 : (st.hcState === 1 ? 0 : 2);
          ch.push({ iid: ht.hcStateIid, value: st.hcState });
        } else if (isStepUp || isStepDown) {
          const t = Math.max(tMin, Math.min(tMax, (Number(st.tempC) || 21) + (isStepUp ? 1 : -1)));
          st.tempC = t;
          if (ht.coolThrIid) ch.push({ iid: ht.coolThrIid, value: t });
          if (ht.heatThrIid) ch.push({ iid: ht.heatThrIid, value: t });
        } else if (isAnalog || act === 'hue') {
          const effPct = act === 'hue' ? Math.round((deg / 360) * 100) : pct;
          const t = Math.max(tMin, Math.min(tMax, Math.round(tMin + (effPct / 100) * (tMax - tMin))));
          if (ht.coolThrIid) ch.push({ iid: ht.coolThrIid, value: t });
          if (ht.heatThrIid) ch.push({ iid: ht.heatThrIid, value: t });
          if (ht.rotIid && act === 'brightness') ch.push({ iid: ht.rotIid, value: Math.max(15, pct) });
        }
      }
    } else if (ht.actIid && ht.purStateIid) {
      // AirPurifier (Dyson ASH / GSH)
      if (isOffCmd) {
        ch.push({ iid: ht.actIid, value: 0 });
      } else {
        ch.push({ iid: ht.actIid, value: 1 });
        if (act === 'mode' || act === 'set_white') {
          st.purAuto = st.purAuto ? 0 : 1;
          ch.push({ iid: ht.purStateIid, value: st.purAuto });
        } else if (isStepUp || isStepDown) {
          if (ht.rotIid) {
            st.speed = Math.max(10, Math.min(100, (Number(st.speed) || 50) + (isStepUp ? 20 : -20)));
            ch.push({ iid: ht.purStateIid, value: 0 });
            ch.push({ iid: ht.rotIid, value: st.speed });
          }
        } else if (isAnalog && ht.rotIid) {
          ch.push({ iid: ht.purStateIid, value: 0 }); // Manual speed
          ch.push({ iid: ht.rotIid, value: Math.max(10, pct) });
        } else if (isNightCmd && ht.rotIid) {
          ch.push({ iid: ht.rotIid, value: 15 });
        }
      }
    } else if (ht.actIid && ht.humThrIid) {
      // HumidifierDehumidifier
      if (isOffCmd) {
        ch.push({ iid: ht.actIid, value: 0 });
      } else {
        ch.push({ iid: ht.actIid, value: 1 });
        if (isAnalog) ch.push({ iid: ht.humThrIid, value: Math.max(25, Math.min(85, pct)) });
      }
    } else if (ht.actIid && ht.rotIid) {
      // Fanv2 — D30: N-speed quantization (100/N), optional Off (0%) notch, fanTestBucket & 1.2s dedupe
      const fc = (ruleSpec && ruleSpec.fanConfig) || {};
      const rawN = fc.speedCount || (ruleSpec && ruleSpec.fanSpeedCount) || 6;
      const smooth = String(rawN).toLowerCase() === 'smooth';
      const nSpd = Math.max(2, Math.min(12, smooth ? 6 : (Number(rawN) || 6)));
      const incOff = fc.includeOff !== undefined ? Boolean(fc.includeOff) : (ruleSpec && ruleSpec.includeOff !== undefined ? Boolean(ruleSpec.includeOff) : true);
      const qFan = (inPct) => {
        const p = Math.max(0, Math.min(100, Number(inPct) || 0));
        if (smooth) return { bucket: Math.round(p), pct: Math.round(p), isOff: p === 0 };
        if (incOff) {
          const idx = Math.min(nSpd, Math.floor((p * (nSpd + 1)) / 100.0001));
          return idx === 0 ? { bucket: 0, pct: 0, isOff: true } : { bucket: idx, pct: Math.round((idx * 100) / nSpd), isOff: false };
        }
        const k = Math.min(nSpd, Math.max(1, Math.floor((p * nSpd) / 100.0001) + 1));
        return { bucket: k, pct: Math.round((k * 100) / nSpd), isOff: false };
      };
      const testB = (ruleSpec && ruleSpec.fanTestBucket !== undefined && ruleSpec.fanTestBucket !== null) ? Number(ruleSpec.fanTestBucket) : null;
      if (isOffCmd) {
        st.lastFanBucket = 0; st.lastFanBucketTs = Date.now();
        ch.push({ iid: ht.actIid, value: 0 });
      } else if (act === 'mode' && ht.swingIid) {
        st.swing = st.swing ? 0 : 1;
        ch.push({ iid: ht.actIid, value: 1 });
        ch.push({ iid: ht.swingIid, value: st.swing });
      } else if (act === 'mode_speed_up' || act === 'speed_up' || act === 'mode_speed_down' || act === 'speed_down' || isStepUp || isStepDown) {
        const up = isStepUp || act.includes('up');
        const stepPct = Math.round(100 / nSpd);
        st.speed = Math.max(stepPct, Math.min(100, st.speed + (up ? stepPct : -stepPct)));
        ch.push({ iid: ht.actIid, value: 1 });
        ch.push({ iid: ht.rotIid, value: st.speed });
      } else if (testB !== null) {
        const tb = Math.max(0, Math.min(nSpd, Math.round(testB)));
        if (tb === 0) {
          st.speed = 0; st.lastFanBucket = 0; st.lastFanBucketTs = Date.now();
          ch.push({ iid: ht.actIid, value: 0 });
        } else {
          st.speed = Math.round((tb * 100) / nSpd);
          st.lastFanBucket = tb; st.lastFanBucketTs = Date.now();
          ch.push({ iid: ht.actIid, value: 1 });
          ch.push({ iid: ht.rotIid, value: st.speed });
        }
      } else if (isAnalog) {
        const effPct = act === 'hue' ? Math.round(((deg === 360 ? 360 : (deg % 360)) / 360) * 100) : pct;
        const q = qFan(effPct);
        const now = Date.now();
        if (st.lastFanBucket === q.bucket && (now - (st.lastFanBucketTs || 0)) < 1200) {
          return; // Dedupe inside same speed bucket within 1.2s
        }
        st.lastFanBucket = q.bucket; st.lastFanBucketTs = now;
        if (q.isOff) {
          st.speed = 0;
          ch.push({ iid: ht.actIid, value: 0 });
        } else {
          st.speed = q.pct;
          ch.push({ iid: ht.actIid, value: 1 });
          ch.push({ iid: ht.rotIid, value: st.speed });
        }
      } else if (isNightCmd) {
        st.speed = Math.round(100 / nSpd);
        ch.push({ iid: ht.actIid, value: 1 });
        ch.push({ iid: ht.rotIid, value: st.speed });
      } else {
        ch.push({ iid: ht.actIid, value: 1 });
      }
    } else if (ht.posIid) {
      // WindowCovering / Motorized Window / Motorized Door
      let tp = (ruleSpec && ['slider_range','preset_jump'].includes(ruleSpec.behaviorMode)) ? pct : (mode === 'open' ? 100 : (mode === 'close' ? 0 : (isOffCmd ? 0 : (isNightCmd ? 15 : (act === 'on' ? 100 : (act === 'set_white' ? 50 : pct))))));
      ch.push({ iid: ht.posIid, value: Math.max(0, Math.min(100, tp)) });
    } else if (ht.actIid) {
      // Irrigation Valve / Garden Faucet / Smart TV
      const v = isOffCmd || isNightCmd ? 0 : 1;
      ch.push({ iid: ht.actIid, value: v });
      if (v && ht.tvInputIid && (act === 'mode' || act === 'mode_speed_up')) {
        st.tvInput = (st.tvInput % 4) + 1;
        ch.push({ iid: ht.tvInputIid, value: st.tvInput });
      }
    } else if (ht.onIid) {
      // Lightbulb / Switch / SmartPlug Outlet
      const v = mode === 'open' ? true : (isOffCmd ? false : true);
      ch.push({ iid: ht.onIid, value: v });
      if (v) {
        if (ht.briIid && (act === 'brightness' || act === 'slider')) {
          ch.push({ iid: ht.briIid, value: Math.max(1, pct) });
        } else if (isNightCmd) {
          if (ht.briIid) ch.push({ iid: ht.briIid, value: 5 });
          if (ht.cctIid) ch.push({ iid: ht.cctIid, value: 370 });
        } else if (act === 'hue' && ht.hueIid) {
          ch.push({ iid: ht.hueIid, value: deg });
          if (ht.satIid) ch.push({ iid: ht.satIid, value: 95 });
        } else if (act === 'saturation' && ht.satIid) {
          ch.push({ iid: ht.satIid, value: pct });
        } else if ((act === 'kelvin' || act === 'color_temp' || act === 'temperature' || act === 'set_white') && ht.cctIid) {
          const mired = act === 'set_white' ? 250 : Math.max(153, Math.min(400, Math.round(400 - (pct / 100) * (400 - 153))));
          if (ht.satIid) ch.push({ iid: ht.satIid, value: 0 });
          ch.push({ iid: ht.cctIid, value: mired });
        }
      }
    }

    if (ch.length) {
      this.queueHapWrite(ht.host, ht.port, aid, ch);
    }
  }
}

module.exports = { UniversalHapBinder, scanLanMdnsHapAccessories };
