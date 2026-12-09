'use strict';

const net = require('net');
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');

class MiniMqttClient extends EventEmitter {
  constructor(host, port, clientId, log) {
    super();
    this.host = host || '127.0.0.1';
    this.port = Number(port) || 1883;
    this.clientId = clientId || ('milight_twin_' + Math.random().toString(16).slice(2, 8));
    this.log = log || console;
    this.sock = null;
    this.buf = Buffer.alloc(0);
    this.pktId = 1;
    this.subs = new Set();
    this.pingTimer = null;
    this.connected = false;
  }

  connect() {
    if (this.sock) { try { this.sock.destroy(); } catch (_) {} this.sock = null; }
    this.buf = Buffer.alloc(0);
    const sock = net.createConnection({ host: this.host, port: this.port });
    this.sock = sock;
    sock.on('connect', () => {
      const vh = Buffer.from([0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, 0x04, 0x02, 0x00, 0x3c]);
      const body = Buffer.concat([vh, this._strBuf(this.clientId)]);
      this.sock.write(Buffer.concat([Buffer.from([0x10]), this._encodeRemLen(body.length), body]));
    });
    sock.on('data', (chunk) => { this.buf = Buffer.concat([this.buf, chunk]); this._drainPackets(); });
    sock.on('error', () => {});
    sock.on('close', () => {
      this.connected = false;
      if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
      setTimeout(() => this.connect(), 3500);
    });
  }

  _encodeRemLen(len) {
    const out = [];
    do { let d = len % 128; len = Math.floor(len / 128); if (len > 0) d |= 0x80; out.push(d); } while (len > 0);
    return Buffer.from(out);
  }
  _strBuf(s) {
    const b = Buffer.from(String(s), 'utf8'), len = Buffer.alloc(2);
    len.writeUInt16BE(b.length, 0);
    return Buffer.concat([len, b]);
  }
  subscribe(topic) {
    this.subs.add(topic);
    if (!this.connected || !this.sock) return;
    const id = (this.pktId++ & 0x7fff) || 1, vh = Buffer.alloc(2);
    vh.writeUInt16BE(id, 0);
    const body = Buffer.concat([vh, this._strBuf(topic), Buffer.from([0x00])]);
    this.sock.write(Buffer.concat([Buffer.from([0x82]), this._encodeRemLen(body.length), body]));
  }
  publish(topic, payloadStr, retain = false) {
    if (!this.connected || !this.sock || !topic) return;
    const body = Buffer.concat([this._strBuf(topic), Buffer.from(String(payloadStr), 'utf8')]);
    this.sock.write(Buffer.concat([Buffer.from([retain ? 0x31 : 0x30]), this._encodeRemLen(body.length), body]));
  }
  _drainPackets() {
    while (this.buf.length >= 2) {
      const hdr = this.buf[0];
      let mult = 1, val = 0, idx = 1, byte;
      do { if (idx >= this.buf.length) return; byte = this.buf[idx++]; val += (byte & 0x7f) * mult; mult *= 128; } while ((byte & 0x80) !== 0);
      if (this.buf.length < idx + val) return;
      const pkt = this.buf.subarray(idx, idx + val);
      this.buf = this.buf.subarray(idx + val);
      const type = hdr >> 4;
      if (type === 2) {
        this.connected = true;
        for (const t of this.subs) this.subscribe(t);
        if (this.pingTimer) clearInterval(this.pingTimer);
        this.pingTimer = setInterval(() => { if (this.connected && this.sock) this.sock.write(Buffer.from([0xc0, 0x00])); }, 25000);
        this.emit('connected');
      } else if (type === 3) {
        const isRetained = Boolean(hdr & 0x01), qos = (hdr >> 1) & 0x03;
        const tLen = pkt.readUInt16BE(0);
        const topic = pkt.subarray(2, 2 + tLen).toString('utf8');
        const payload = pkt.subarray(2 + tLen + (qos > 0 ? 2 : 0)).toString('utf8');
        this.emit('message', topic, payload, isRetained);
      }
    }
  }
}

// Physical MiBoxer sliders transmit ~24%..100% (~61..255 on 0..255, or ~24..100 on 0..100).
// Remap physical travel to full 0%..100% with ~3% snap deadzones at both ends.
function sliderToFullPct(rawVal, srcKind = 'rf', is100Scale = false) {
  const v = Number(rawVal);
  if (Number.isNaN(v)) return 0;
  if (srcKind === 'ui') {
    if (v > 100) return Math.max(0, Math.min(100, Math.round((v / 255) * 100)));
    return Math.max(0, Math.min(100, Math.round(v)));
  }
  if (is100Scale) {
    if (v <= 27) return 0;
    if (v >= 97) return 100;
    return Math.max(0, Math.min(100, Math.round(((v - 27) / (97 - 27)) * 100)));
  }
  if (v <= 68) return 0;
  if (v >= 246) return 100;
  return Math.max(0, Math.min(100, Math.round(((v - 68) / (246 - 68)) * 100)));
}

const DEFAULT_DEVICES = [
  { id: 'z1_curtains',   zone: 1, name: '[Virtual] Z1 Living Curtains',  room: 'Living Room', kind: 'curtain',    position: 85, open: true },
  { id: 'z2_blinds',     zone: 2, name: '[Virtual] Z2 Study Blinds',     room: 'Study',       kind: 'blind',      position: 70, open: true },
  { id: 'z3_ac',         zone: 3, name: '[Virtual] Z3 Bedroom Split AC', room: 'Bedroom',     kind: 'ac',         active: true, hvacMode: 'cool', currentTemp: 22, targetTemp: 20, fanPct: 65 },
  { id: 'z4_fan',        zone: 4, name: '[Virtual] Z4 Lounge Fan',       room: 'Living Room', kind: 'fan',        active: true, speed: 55 },
  { id: 'z5_radiator',   zone: 5, name: '[Virtual] Z5 Hall Radiator',    room: 'Hall / Bath', kind: 'radiator',   active: false, hvacMode: 'off', currentTemp: 20, targetTemp: 24, valvePct: 0 },
  { id: 'z6_garage',     zone: 6, name: '[Virtual] Z6 Garage Door',      room: 'Garage',      kind: 'garage',     open: false, position: 0 },
  { id: 'z7_gate',       zone: 7, name: '[Virtual] Z7 Entrance Gate',    room: 'Driveway',    kind: 'gate',       open: false, position: 0 },
  { id: 'z8_sprinklers', zone: 8, name: '[Virtual] Z8 Lawn Sprinklers',  room: 'Front Lawn',  kind: 'sprinkler',  active: false, flowPct: 80 },
  { id: 'z0_driveway',   zone: 0, name: '[Virtual] Driveway Bollard Lights', room: 'Driveway',    kind: 'rgb_light',  on: true,  bri: 85, hue: 36,  sat: 35, ct: 290, colorMode: 'ct', presetIdx: 0, presetName: 'Warm 2700K' },
  { id: 'lounge_cove',   zone: 1, name: '[Virtual] Lounge RGB CCT Cove',   room: 'Living Room', kind: 'rgb_light',  on: true,  bri: 90, hue: 32,  sat: 25, ct: 270, colorMode: 'ct', presetIdx: 0, presetName: 'Lounge Warm' },
  { id: 'bed_pendant',   zone: 3, name: '[Virtual] Bedroom CCT Pendants',  room: 'Bedroom',     kind: 'cct_light',  on: true,  bri: 75, ct: 310, colorMode: 'ct' },
  { id: 'bed_purifier',  zone: 3, name: '[Virtual] Bedroom Air Purifier',  room: 'Bedroom',     kind: 'purifier',   active: true, autoMode: true, speed: 75 },
  { id: 'study_humid',   zone: 2, name: '[Virtual] Study Mist Humidifier', room: 'Study',       kind: 'humidifier', active: true, humidity: 55 },
  { id: 'lounge_tv',     zone: 1, name: '[Virtual] Lounge TV and Sonos',   room: 'Living Room', kind: 'media',      on: true, volume: 45, inputName: 'Apple TV' },
  { id: 'front_lock',    zone: 7, name: '[Virtual] Front Door Smart Lock', room: 'Entrance',    kind: 'lock',       locked: true },
  { id: 'patio_fountain',zone: 8, name: '[Virtual] Patio Fountain Plug',   room: 'Front Lawn',  kind: 'outlet',     on: true },
  { id: 'lounge_hps1',   zone: 1, name: '[Virtual] HPS1 Human Presence',   room: 'Living Room', kind: 'occupancy',  detected: true, lux: 185, modelSku: 'HPS1-RF' },
  { id: 'entry_pir1',    zone: 0, name: '[Virtual] PIR1 Entrance Motion',  room: 'Entrance',    kind: 'motion',     detected: false, battery: 100, modelSku: 'PIR1-RF' },
  { id: 'home_alarm',    zone: 0, name: '[Virtual] Home Security Panel',   room: 'Whole Home',  kind: 'security',   mode: 'disarmed', stateCode: 3 },
  { id: 'scene_mode',    zone: 9, name: '[Virtual] Scene and Beat Mode',     room: 'Whole Home',  kind: 'scene',      on: false, scene: 'sunset', speedBpm: 90 }
];

const FACTORY_SANDBOX_BINDINGS = [
  { remoteHex: '*', zone: 0, targetId: 'master_all',    note: 'Master All Zones ON / OFF / Night Lockdown (S+/S- = Driveway Toggle)' },
  { remoteHex: '*', zone: 1, targetId: 'z1_curtains',   note: 'ON/OFF = Open/Close • Brightness = Curtain %' },
  { remoteHex: '*', zone: 2, targetId: 'z2_blinds',     note: 'ON/OFF = Raise/Lower • Brightness = Blind & Window Tilt %' },
  { remoteHex: '*', zone: 3, targetId: 'z3_ac',         note: 'ON/OFF = Power • Color/CCT = Cool 16°C..Heat 28°C • Bri = Fan' },
  { remoteHex: '*', zone: 4, targetId: 'z4_fan',        note: 'ON/OFF = Spin/Stop • Brightness or S+/S- = Fan RPM %' },
  { remoteHex: '*', zone: 5, targetId: 'z5_radiator',   note: 'ON/OFF = Valve • Brightness/CCT = Thermal Output %' },
  { remoteHex: '*', zone: 6, targetId: 'z6_garage',     note: 'ON/OFF = Roll Up/Down • Brightness = Door Height %' },
  { remoteHex: '*', zone: 7, targetId: 'z7_gate',       note: 'ON/OFF = Slide Open/Shut • Brightness = Gate Travel %' },
  { remoteHex: '*', zone: 8, targetId: 'z8_sprinklers', note: 'ON/OFF = Pop-Up Spray • Brightness = Water Throw %' }
];

const SCENE_ORDER = ['day', 'sunset', 'night', 'party'];

class SmartHomeTwinEngine extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.mqttHost = opts.mqttHost || '127.0.0.1';
    this.mqttPort = Number(opts.mqttPort) || 1883;
    this.httpPort = Number(opts.httpPort) || 8588;
    this.hubUrl = String(opts.hubUrl || 'http://milight-hub.local').replace(/\/+$/, '');
    this.haDiscovery = (opts.haDiscovery !== false);
    this.haPrefix = opts.haPrefix || 'homeassistant';
    this.twinBase = opts.twinBase || 'milight/twin';
    this.hbConfigPath = opts.hbConfigPath || '/var/lib/homebridge/config.json';
    this.routingStorePath = path.join('/var/lib/homebridge', 'milight_routing_config.json');
    this.log = opts.log || console;

    this.devices = new Map();
    for (const d of DEFAULT_DEVICES) this.devices.set(d.id, Object.assign({}, d));
    this.remotesByPrefix = new Map();
    this.sseClients = new Set();
    this.uiTxMarks = new Map();
    this.tapTrackers = new Map();
    this.lastEvent = null;

    this.routing = {
      sandboxEnabled: true,
      sandboxBindings: JSON.parse(JSON.stringify(FACTORY_SANDBOX_BINDINGS)),
      realRules: []
    };
    try {
      if (fs.existsSync(this.routingStorePath)) {
        const raw = JSON.parse(fs.readFileSync(this.routingStorePath, 'utf8'));
        if (typeof raw.sandboxEnabled === 'boolean') this.routing.sandboxEnabled = raw.sandboxEnabled;
        if (Array.isArray(raw.sandboxBindings) && raw.sandboxBindings.length) this.routing.sandboxBindings = raw.sandboxBindings;
        if (Array.isArray(raw.realRules)) this.routing.realRules = raw.realRules;
      }
    } catch (_) {}
  }

  _saveRoutingStore() {
    try { fs.writeFileSync(this.routingStorePath, JSON.stringify(this.routing, null, 2), 'utf8'); } catch (_) {}
  }

  // [PATCH_DIRECT_3D_VIRTUAL_EXEC_V2]
  _loadPublishedRemotesStore() {
    if (this._pubStoreLoaded) return this._publishedRemotes;
    this._pubStoreLoaded = true;
    this._publishedRemotes = new Map();
    this._pubStorePath = path.join('/var/lib/homebridge', 'milight_published_remotes.json');
    try {
      if (fs.existsSync(this._pubStorePath)) {
        const raw = JSON.parse(fs.readFileSync(this._pubStorePath, 'utf8') || '{}');
        Object.entries(raw).forEach(([k, v]) => this._publishedRemotes.set(String(k).toUpperCase(), v));
      }
    } catch (_) {}
    return this._publishedRemotes;
  }

  _savePublishedRemoteToDisk(obj) {
    const map = this._loadPublishedRemotesStore();
    if (obj && obj.id) {
      map.set(String(obj.id).toUpperCase(), obj);
      if (obj.hexId) map.set(String(obj.hexId).toUpperCase(), obj);
      try {
        const out = {};
        for (const [k, v] of map.entries()) out[k] = v;
        fs.writeFileSync(this._pubStorePath, JSON.stringify(out), 'utf8');
      } catch (_) {}
    }
  }

  executeLocalVirtualSend(p = {}) {
    const devId = Number(p.device_id || 0);
    const hex = '0x' + devId.toString(16).toUpperCase().padStart(4, '0');
    const hexUp = hex.toUpperCase();
    const z = Number(p.group_id ?? 1);
    const act = String(p.action || 'on').toLowerCase();
    const rawVal = p.value;
    const numVal = (rawVal !== undefined && rawVal !== null && rawVal !== '') ? Number(rawVal) : undefined;
    const pct = numVal !== undefined && Number.isFinite(numVal) ? Math.max(0, Math.min(100, Math.round(numVal))) : 100;
    const gesture = String(p.gesture || (act.endsWith('_hold') ? 'hold' : 'single')).toLowerCase();

    this._suppressHubEchoUntil = Date.now() + 750;
    const updated = [];
    const patchDev = (id, patchObj) => {
      if (!this.devices.has(id)) return null;
      this.applyExternalPatch(id, patchObj);
      const curDev = this.devices.get(id);
      if (curDev && !updated.some(u => u.id === id)) updated.push(curDev);
      return curDev;
    };

    let tid = p.target_id ? String(p.target_id) : null;
    if (!tid && (hexUp === '0X3DB0' || hexUp === '0X3DB4') && /^hue_seg_[1-6]$/.test(act)) {
      const segMap = { hue_seg_1: 'z4_fan', hue_seg_2: 'z1_curtains', hue_seg_3: 'z2_blinds', hue_seg_4: 'z3_ac', hue_seg_5: 'z5_radiator', hue_seg_6: 'scene_mode' };
      tid = segMap[act] || null;
    }
    if (!tid) {
      if (z === 9) tid = 'scene_mode';
      else {
        const binds = (this.routing && Array.isArray(this.routing.sandboxBindings)) ? this.routing.sandboxBindings : FACTORY_SANDBOX_BINDINGS;
        const b = binds.find(x => Number(x.zone) === z && (x.remoteHex === '*' || String(x.remoteHex || '').toUpperCase() === hexUp));
        tid = b ? b.targetId : ({0:'master_all',1:'z1_curtains',2:'z2_blinds',3:'z3_ac',4:'z4_fan',5:'z5_radiator',6:'z6_garage',7:'z7_gate',8:'z8_sprinklers',9:'scene_mode'}[z] || 'z1_curtains');
      }
    }

    if (act === 'mode' && tid !== 'scene_mode') {
      const scDev = this.devices.get('scene_mode') || { scene: 'day' };
      const nextSc = SCENE_ORDER[(SCENE_ORDER.indexOf(scDev.scene) + 1) % SCENE_ORDER.length] || 'sunset';
      patchDev('scene_mode', { scene: nextSc, on: nextSc !== 'day' });
    } else if (tid === 'scene_mode') {
      const scDev = this.devices.get('scene_mode') || { scene: 'day' };
      if (p.scene) {
        patchDev('scene_mode', { scene: p.scene, on: p.scene !== 'day' });
      } else if (act === 'off' || act === 'zone_off' || act.endsWith('_hold')) {
        patchDev('scene_mode', { scene: 'day', on: false });
      } else {
        const nextSc = SCENE_ORDER[(SCENE_ORDER.indexOf(scDev.scene) + 1) % SCENE_ORDER.length] || 'party';
        patchDev('scene_mode', { scene: nextSc, on: nextSc !== 'day' });
      }
    } else if (tid === 'master_all') {
      const dLight = this.devices.get('z0_driveway') || {};
      if (act === 'slider' || act === 'brightness') {
        patchDev('z0_driveway', { on: pct > 2, bri: pct });
      } else if (act === 'hue') {
        patchDev('z0_driveway', { on: true, colorMode: 'hs', hue: ((Math.round(numVal || 0) % 360) + 360) % 360, sat: 90 });
      } else if (act === 'color_temp' || act === 'kelvin') {
        const mired = (numVal && numVal > 100) ? Math.round(numVal) : Math.round(370 - (pct / 100) * 217);
        patchDev('z0_driveway', { on: true, colorMode: 'ct', ct: mired, sat: 0 });
      } else if (act === 'mode_speed_up') {
        patchDev('z0_driveway', { on: !dLight.on, bri: !dLight.on ? (dLight.bri > 10 ? dLight.bri : 90) : dLight.bri });
      } else if (act === 'mode_speed_down') {
        const moods = [
          { on: true, colorMode: 'ct', ct: 360, bri: 85, presetName: 'Warm 2700K' },
          { on: true, colorMode: 'ct', ct: 175, bri: 100, presetName: 'Daylight 5800K' },
          { on: true, colorMode: 'hs', hue: 28, sat: 92, bri: 90, presetName: 'Amber Gold' },
          { on: true, colorMode: 'hs', hue: 195, sat: 90, bri: 88, presetName: 'Ocean Cyan' },
          { on: true, colorMode: 'hs', hue: 285, sat: 88, bri: 85, presetName: 'Royal Violet' }
        ];
        this._moodIdx = ((this._moodIdx || 0) + 1) % moods.length;
        patchDev('z0_driveway', moods[this._moodIdx]);
      } else if (act === 'night_mode' || act === 'off_hold' || (act === 'off' && gesture === 'hold')) {
        patchDev('z0_driveway',   { on: true, bri: 15, sat: 0, ct: 360, colorMode: 'ct', presetName: 'Night 15%' });
        patchDev('z1_curtains',   { position: 0, open: false });
        patchDev('z2_blinds',     { position: 0, open: false });
        patchDev('z6_garage',     { open: false, position: 0 });
        patchDev('z7_gate',       { open: false, position: 0 });
        patchDev('z8_sprinklers', { active: false, flowPct: 0 });
        patchDev('lounge_cove',   { on: false });
        patchDev('bed_pendant',   { on: true, bri: 12, ct: 365 });
        patchDev('front_lock',    { locked: true });
        patchDev('patio_fountain',{ on: false });
        patchDev('home_alarm',    { mode: 'night', stateCode: 2 });
        patchDev('scene_mode',    { scene: 'night', on: true });
      } else {
        const anyOpen = Boolean((this.devices.get('z1_curtains') || {}).open || (this.devices.get('z4_fan') || {}).active || dLight.on);
        const turnOn = act === 'toggle' ? !anyOpen : (act !== 'off' && act !== 'zone_off');
        if (!turnOn) {
          patchDev('z0_driveway',   { on: false });
          patchDev('z1_curtains',   { position: 0, open: false });
          patchDev('z2_blinds',     { position: 0, open: false });
          patchDev('z3_ac',         { active: false, hvacMode: 'off' });
          patchDev('z4_fan',        { active: false, speed: 0 });
          patchDev('z5_radiator',   { active: false, hvacMode: 'off', valvePct: 0 });
          patchDev('z6_garage',     { open: false, position: 0 });
          patchDev('z7_gate',       { open: false, position: 0 });
          patchDev('z8_sprinklers', { active: false, flowPct: 0 });
        } else {
          patchDev('z0_driveway',   { on: true, bri: 90 });
          patchDev('z1_curtains',   { position: 100, open: true });
          patchDev('z2_blinds',     { position: 100, open: true });
          patchDev('z3_ac',         { active: true, hvacMode: 'cool', targetTemp: 20 });
          patchDev('z4_fan',        { active: true, speed: 65 });
          patchDev('scene_mode',    { scene: 'day', on: false });
        }
      }
    } else {
      const dev = this.devices.get(tid);
      if (dev) {
        const isHoldOff = act.endsWith('_hold') || (gesture === 'hold' && p.hold_on === false);
        const segM = String(act).match(/^(hue|cct|sat|bri)_seg_([0-9]+)$/);
        if (dev.kind === 'humidifier') {
          if (act === 'slider' || act === 'brightness' || act === 'step') patchDev(tid, { active: pct > 3, humidity: pct > 3 ? pct : 0 });
          else if (act === 'off' || act === 'zone_off' || isHoldOff) patchDev(tid, { active: false });
          else if (act === 'on' || act === 'zone_on') patchDev(tid, { active: true, humidity: dev.humidity > 10 ? dev.humidity : 55 });
          else patchDev(tid, { active: !dev.active });
        } else if (dev.kind === 'media') {
          const inputs = ['Apple TV', 'Sonos Music', 'Cinema HDMI', 'Gaming'];
          if (act === 'slider' || act === 'brightness' || act === 'step') patchDev(tid, { on: pct > 2, volume: pct });
          else if (act === 'mode' || act === 'mode_speed_up') {
            const ni = inputs[(inputs.indexOf(dev.inputName) + 1) % inputs.length];
            patchDev(tid, { on: true, inputName: ni });
          } else if (act === 'off' || act === 'zone_off' || isHoldOff) patchDev(tid, { on: false });
          else if (act === 'on' || act === 'zone_on') patchDev(tid, { on: true });
          else patchDev(tid, { on: !dev.on });
        } else if (dev.kind === 'purifier') {
          if (act === 'slider' || act === 'brightness' || act === 'step') patchDev(tid, { active: pct > 3, speed: pct > 3 ? pct : 0 });
          else if (act === 'off' || act === 'zone_off' || isHoldOff) patchDev(tid, { active: false, speed: 0 });
          else if (act === 'on' || act === 'zone_on') patchDev(tid, { active: true, speed: dev.speed > 10 ? dev.speed : 60 });
          else patchDev(tid, { active: !dev.active, speed: !dev.active ? 60 : 0 });
        } else if (dev.kind === 'lock') {
          const nextLock = (act === 'off' || act === 'night_mode' || isHoldOff) ? true : (act === 'on' ? false : !dev.locked);
          patchDev(tid, { locked: nextLock });
        } else if (dev.kind === 'occupancy' || dev.kind === 'motion') {
          const nextDet = (act === 'off' || act === 'zone_off' || isHoldOff) ? false : (act === 'on' || act === 'zone_on' ? true : !dev.detected);
          patchDev(tid, { detected: nextDet });
          if (tid === 'lounge_hps1' && nextDet) patchDev('lounge_cove', { on: true });
          if (tid === 'entry_pir1' && nextDet) patchDev('z0_driveway', { on: true });
        } else if (dev.kind === 'outlet') {
          const nextOn = (act === 'off' || act === 'zone_off' || isHoldOff) ? false : (act === 'on' || act === 'zone_on' ? true : !dev.on);
          patchDev(tid, { on: nextOn });
        } else if (dev.kind === 'security') {
          const modes = [['stay', 0], ['away', 1], ['night', 2], ['disarmed', 3]];
          if (act === 'off' || isHoldOff) patchDev(tid, { mode: 'disarmed', stateCode: 3 });
          else if (act === 'night_mode') patchDev(tid, { mode: 'night', stateCode: 2 });
          else {
            const idx = (modes.findIndex((m) => m[0] === dev.mode) + 1) % modes.length;
            patchDev(tid, { mode: modes[idx][0], stateCode: modes[idx][1] });
          }
        } else if (dev.kind === 'rgb_light' || dev.kind === 'cct_light') {
          if (act === 'slider' || act === 'brightness' || act === 'step') patchDev(tid, { on: pct > 2, bri: pct });
          else if (act === 'hue') patchDev(tid, { on: true, colorMode: 'hs', hue: ((Math.round(numVal || 0) % 360) + 360) % 360, sat: 90 });
          else if (act === 'color_temp' || act === 'kelvin') patchDev(tid, { on: true, colorMode: 'ct', ct: (numVal && numVal > 100) ? Math.round(numVal) : Math.round(370 - (pct / 100) * 217), sat: 0 });
          else if (act === 'off' || act === 'zone_off' || isHoldOff) patchDev(tid, { on: false });
          else if (act === 'on' || act === 'zone_on' || act === 'set_white') patchDev(tid, { on: true, bri: dev.bri > 5 ? dev.bri : 90 });
          else patchDev(tid, { on: !dev.on, bri: !dev.on ? (dev.bri > 5 ? dev.bri : 90) : dev.bri });
        } else if (dev.kind === 'curtain' || dev.kind === 'blind' || dev.kind === 'garage' || dev.kind === 'gate') {
          const isOpenNow = Boolean(dev.open || Number(dev.position || 0) > 10);
          if (act === 'slider' || act === 'brightness' || act === 'step' || (!segM && (act === 'kelvin' || act === 'color_temp' || act === 'saturation' || act === 'hue') && numVal !== undefined)) {
            patchDev(tid, { position: pct, open: pct > 3 });
          } else if (act === 'mode_speed_up') {
            const np = Math.min(100, Number(dev.position || 0) + 20);
            patchDev(tid, { position: np, open: np > 3 });
          } else if (act === 'mode_speed_down') {
            const np = Math.max(0, Number(dev.position || 0) - 20);
            patchDev(tid, { position: np, open: np > 3 });
          } else if (act === 'off' || act === 'zone_off' || act === 'night_mode' || isHoldOff) {
            patchDev(tid, { position: 0, open: false });
          } else if (act === 'on' || act === 'zone_on' || act === 'set_white') {
            patchDev(tid, { position: 100, open: true });
          } else {
            patchDev(tid, { position: isOpenNow ? 0 : 100, open: !isOpenNow });
          }
        } else if (dev.kind === 'fan') {
          if (act === 'slider' || act === 'brightness' || act === 'step') {
            patchDev(tid, { active: pct > 3, speed: pct > 3 ? pct : 0 });
          } else if (act === 'mode_speed_up') {
            const ns = Math.min(100, (dev.active ? Number(dev.speed || 35) : 15) + 20);
            patchDev(tid, { active: true, speed: ns });
          } else if (act === 'mode_speed_down') {
            const ns = Math.max(0, Number(dev.speed || 0) - 20);
            patchDev(tid, { active: ns > 5, speed: ns > 5 ? ns : 0 });
          } else if (act === 'off' || act === 'zone_off' || act === 'night_mode' || isHoldOff) {
            patchDev(tid, { active: false, speed: 0 });
          } else if (act === 'on' || act === 'zone_on') {
            patchDev(tid, { active: true, speed: dev.speed > 10 ? dev.speed : 65 });
          } else {
            patchDev(tid, { active: !dev.active, speed: !dev.active ? (dev.speed > 10 ? dev.speed : 65) : 0 });
          }
        } else if (dev.kind === 'ac') {
          const acPresets = [
            { active: true, hvacMode: 'cool', targetTemp: 18, fanPct: 90 },
            { active: true, hvacMode: 'cool', targetTemp: 20, fanPct: 65 },
            { active: true, hvacMode: 'cool', targetTemp: 22, fanPct: 45 },
            { active: true, hvacMode: 'heat', targetTemp: 25, fanPct: 60 },
            { active: true, hvacMode: 'heat', targetTemp: 27, fanPct: 85 }
          ];
          if (act === 'step' || segM) {
            const sIdx = p.step ? Math.max(0, Math.min(acPresets.length - 1, Number(p.step) - 1)) : Math.min(acPresets.length - 1, Math.floor((pct / 101) * acPresets.length));
            patchDev(tid, acPresets[sIdx]);
          } else if (act === 'slider' || act === 'color_temp' || act === 'kelvin' || act === 'hue') {
            const normP = act === 'hue' ? Math.round((((numVal || 0) % 360) / 360) * 100) : pct;
            const tempC = Math.round(16 + (normP / 100) * 12);
            patchDev(tid, { active: true, hvacMode: tempC >= 23 ? 'heat' : 'cool', targetTemp: tempC });
          } else if (act === 'brightness' || act === 'saturation') {
            patchDev(tid, { active: pct > 3, hvacMode: pct > 3 ? (dev.hvacMode && dev.hvacMode !== 'off' ? dev.hvacMode : 'cool') : 'off', fanPct: pct });
          } else if (act === 'mode_speed_up') {
            const nt = Math.min(28, Number(dev.targetTemp || 21) + 1);
            patchDev(tid, { active: true, hvacMode: nt >= 23 ? 'heat' : 'cool', targetTemp: nt });
          } else if (act === 'mode_speed_down') {
            const nt = Math.max(16, Number(dev.targetTemp || 21) - 1);
            patchDev(tid, { active: true, hvacMode: nt >= 23 ? 'heat' : 'cool', targetTemp: nt });
          } else if (act === 'off' || act === 'zone_off' || act === 'night_mode' || isHoldOff) {
            patchDev(tid, { active: false, hvacMode: 'off' });
          } else if (act === 'on' || act === 'zone_on') {
            patchDev(tid, { active: true, hvacMode: dev.hvacMode && dev.hvacMode !== 'off' ? dev.hvacMode : 'cool', targetTemp: dev.targetTemp || 20 });
          } else {
            patchDev(tid, { active: !dev.active, hvacMode: !dev.active ? 'cool' : 'off' });
          }
        } else if (dev.kind === 'radiator') {
          if (act === 'slider' || act === 'brightness' || act === 'color_temp' || act === 'kelvin' || act === 'step') {
            patchDev(tid, { active: pct > 3, hvacMode: pct > 3 ? 'heat' : 'off', valvePct: pct });
          } else if (act === 'off' || act === 'zone_off' || isHoldOff) {
            patchDev(tid, { active: false, hvacMode: 'off', valvePct: 0 });
          } else if (act === 'on' || act === 'zone_on') {
            patchDev(tid, { active: true, hvacMode: 'heat', valvePct: dev.valvePct > 10 ? dev.valvePct : 80 });
          } else {
            patchDev(tid, { active: !dev.active, hvacMode: !dev.active ? 'heat' : 'off', valvePct: !dev.active ? 80 : 0 });
          }
        } else if (dev.kind === 'sprinkler') {
          if (act === 'slider' || act === 'brightness' || act === 'step') {
            patchDev(tid, { active: pct > 3, flowPct: pct > 3 ? pct : 0 });
          } else if (act === 'off' || act === 'zone_off' || act === 'night_mode' || isHoldOff) {
            patchDev(tid, { active: false, flowPct: 0 });
          } else if (act === 'on' || act === 'zone_on') {
            patchDev(tid, { active: true, flowPct: dev.flowPct > 10 ? dev.flowPct : 85 });
          } else {
            patchDev(tid, { active: !dev.active, flowPct: !dev.active ? (dev.flowPct > 10 ? dev.flowPct : 85) : 0 });
          }
        }
      }
    }

    const nowMs = Date.now();
    const isScrub = (act === 'slider' || gesture === 'slider');
    if (!isScrub || !this._lastScrubSseMs || (nowMs - this._lastScrubSseMs >= 110)) {
      this._lastScrubSseMs = nowMs;
      this._broadcastSse('rf_event', {
        event: {
          device_id: devId,
          hex,
          remoteName: p.remote_name || hex,
          zone: z,
          action: p.raw_action || act,
          value: numVal,
          source: p.source || 'ui',
          gesture: gesture
        },
        updated
      });
    }
    return updated;
  }
  // [/PATCH_DIRECT_3D_VIRTUAL_EXEC_V2]

  resetSandboxDefaults() {
    this.routing.sandboxEnabled = true;
    this.routing.sandboxBindings = JSON.parse(JSON.stringify(FACTORY_SANDBOX_BINDINGS));
    for (const d of DEFAULT_DEVICES) {
      this.devices.set(d.id, Object.assign({}, d));
      const cur = this.devices.get(d.id);
      this._publishTwinState(cur);
      this.emit('deviceUpdated', cur, 'reset');
    }
    this._saveRoutingStore();
    this._broadcastSse('init', this.getSnapshot());
    return this.routing;
  }

  start() {
    this.mqtt = new MiniMqttClient(this.mqttHost, this.mqttPort, null, this.log);
    this.mqtt.subscribe('milight/remotes_registry/#');
    this.mqtt.subscribe(`${this.twinBase}/+/set`);
    this.mqtt.on('connected', () => {
      for (const dev of this.devices.values()) this._publishTwinState(dev);
    });
    this.mqtt.on('message', (topic, payload, isRetained) => {
      if (!isRetained && topic.startsWith('milight/updates/')) this._relayRfToHub(topic, payload);
      if (topic.startsWith('milight/remotes_registry/')) this._onRegistry(payload);
      else if (topic.startsWith(`${this.twinBase}/`) && topic.endsWith('/set')) { if (!isRetained) this._onExternalSet(topic, payload); }
      else if (topic.endsWith('/event')) { if (!isRetained) this._onRemoteEvent(topic, payload); }
    });
    this._rawUpdSub = true; this.mqtt.subscribe('milight/updates/+/+/+'); // [EAGER_SUB]
    this.mqtt.connect();
    this.hubLinksByPhysHex = new Map();
    this._refreshHubLinks();
    setInterval(() => this._refreshHubLinks(), 4000);
    this._startHttpServer();
  }

  _refreshHubLinks() {
    const req = http.get(`${this.hubUrl}/api/remotes`, { timeout: 2500 }, (res) => {
      let b = ''; res.on('data', (c) => (b += c));
      res.on('end', () => {
        try {
          const arr = JSON.parse(b);
          const nextMap = new Map();
          for (const r of (Array.isArray(arr) ? arr : [])) {
            const lHex = String(r.linked_hex_id || '').toUpperCase();
            if (lHex) {
              if (!nextMap.has(lHex)) nextMap.set(lHex, []);
              nextMap.get(lHex).push(r);
            }
          }
          this.hubLinksByPhysHex = nextMap;
        } catch (_) {}
      });
    });
    req.on('error', () => {}); req.on('timeout', () => req.destroy());
  }

  _mapLinkedSegment(linkedRem, act, val, z) {
    const tz = (linkedRem && linkedRem.touch_zones) || {};
    const cal = (linkedRem && linkedRem.calibration) || {};
    const zBit = z < 16 ? (1 << z) : 0x8000;
    const a = String(act || '').toLowerCase();
    const numVal = (val !== undefined && val !== null && val !== '') ? Number(val) : -1;

    if (a === 'hue' && numVal >= 0 && tz.hue_ring && tz.hue_ring.enabled && ((tz.hue_ring.zone_mask ?? 65535) & zBit)) {
      const n = Math.min(12, Math.max(2, Number(tz.hue_ring.segments || 4)));
      const span = 360 / n;
      let h = numVal > 360 ? (numVal / 255) * 360 : numVal;
      h = ((h % 360) + 360) % 360;
      let deg = (248 - h + 360) % 360;
      if (cal.hue_invert) deg = (360 - deg) % 360;
      if (cal.hue_offset) deg = (deg + Number(cal.hue_offset) + 360) % 360;
      const rel = ((deg - Number(tz.hue_ring.offset_deg || 0)) % 360 + 360) % 360;
      const posInSeg = rel % span;
      const guardDeg = Math.min(4.5, span * 0.08);
      if (posInSeg < guardDeg || posInSeg > (span - guardDeg)) {
        return '__deadzone__';
      }
      return `hue_seg_${Math.min(n, Math.max(1, Math.floor(rel / span) + 1))}`;
    }

    let targetBar = null, pref = '';
    if (a === 'saturation' && tz.sat_bar && tz.sat_bar.enabled && ((tz.sat_bar.zone_mask ?? 65535) & zBit)) {
      targetBar = tz.sat_bar; pref = 'sat_seg_';
    } else if ((a === 'color_temp' || a === 'kelvin') && tz.cct_bar && tz.cct_bar.enabled && ((tz.cct_bar.zone_mask ?? 65535) & zBit)) {
      targetBar = tz.cct_bar; pref = 'cct_seg_';
    } else if ((a === 'color_temp' || a === 'kelvin') && tz.sat_bar && tz.sat_bar.enabled && ((tz.sat_bar.zone_mask ?? 65535) & zBit)) {
      targetBar = tz.sat_bar; pref = 'sat_seg_';
    } else if (a === 'brightness' || a === 'level') { if (tz.bri_bar && tz.bri_bar.enabled && ((tz.bri_bar.zone_mask ?? 65535) & zBit)) { targetBar = tz.bri_bar; pref = 'bri_seg_'; } else if (String((linkedRem && linkedRem.hex_id) || '').toUpperCase() === '0X3DB8') { return 'brightness'; } } if (false) {
      targetBar = tz.bri_bar; pref = 'bri_seg_';
    }

    if (targetBar && numVal >= 0) {
      const n = Math.min(6, Math.max(2, Number(targetBar.segments || 4)));
      const rawPct = numVal > 100 ? (numVal / 255) * 100 : Math.max(0, Math.min(100, numVal));
      if (pref === 'sat_seg_') {
        const segSpan = 100 / n;
        const posInBar = rawPct % segSpan;
        if (rawPct > 4 && rawPct < 96 && (posInBar < 5.5 || posInBar > segSpan - 5.5)) return '__deadzone__';
        const fromTopIdx = Math.min(n - 1, Math.max(0, Math.floor((rawPct / 100.0001) * n)));
        const idx = (n - 1) - fromTopIdx;
        return `sat_seg_${idx + 1}`;
      }
      let effPct = rawPct;
      if (pref === 'bri_seg_') {
        effPct = rawPct <= 26.5 ? 0 : (rawPct >= 98 ? 100 : ((rawPct - 26.5) / (98 - 26.5)) * 100);
      }
      const idx = Math.min(n - 1, Math.max(0, Math.floor((effPct / 100.0001) * n)));
      return `${pref}${idx + 1}`;
    }
    return act;
  }

  _onRegistry(payload) {
    if (!payload || !payload.trim()) return;
    try {
      const m = JSON.parse(payload);
      const devId = Number(m.device_id ?? m.id ?? 0);
      if (!devId) return;
      const hex = '0x' + devId.toString(16).toUpperCase().padStart(4, '0');
      const prefix = String(m.topic_prefix || m.prefix || `milight/actions/rem_${devId.toString(16).toLowerCase()}`).replace(/\/+$/, '');
      const model = m.visual_model || m.model || String(m.remote_type || 'FUT089').toUpperCase();
      this.remotesByPrefix.set(prefix, {
        device_id: devId, hex_id: hex, hex, visual_model: model, model,
        remote_type: String(m.remote_type || m.type || 'fut089'),
        name: m.name || `${model} (${hex})`, topic_prefix: prefix, prefix,
        num_zones: Number(m.num_zones ?? m.zones ?? 8), zones: Number(m.num_zones ?? m.zones ?? 8),
        gestures: m.gestures || { short: true, long: true, double: false, triple: false, window_ms: 360 },
        touch_zones: m.touch_zones || {}
      });
      this.mqtt.subscribe(`${prefix}/zone/+/event`);
      if (!this._rawUpdSub) { this._rawUpdSub = true; this.mqtt.subscribe('milight/updates/+/+/+'); }
    } catch (_) {}
  }

  _resolveSandboxTargets(remoteHex, zone) {
    if (['0X4542', '0X125C'].includes(String(remoteHex || '').toUpperCase())) return [];
    if (this._suppressHubEchoUntil && Date.now() < this._suppressHubEchoUntil) return [];
    if (!this.routing.sandboxEnabled) return [];
    const exact = this.routing.sandboxBindings.filter((b) => String(b.remoteHex || '*').toUpperCase() === String(remoteHex || '').toUpperCase() && Number(b.zone) === Number(zone));
    const chosen = exact.length ? exact : this.routing.sandboxBindings.filter((b) => (b.remoteHex === '*' || !b.remoteHex) && Number(b.zone) === Number(zone));
    return chosen.map((b) => b.targetId).filter((t) => t && t !== 'none');
  }

  _onHubRawUpdate(topic, payload) {
    const parts = String(topic || '').trim().split('/');
    if (parts.length < 5 || parts[1] !== 'updates') return false;
    let d; try { d = JSON.parse(payload); } catch (_) { return true; }
    if (!d || typeof d !== 'object') return true;
    const rawHx = parts[2].toUpperCase();
    const hex = rawHx.startsWith('0X') ? ('0x' + rawHx.slice(2)) : ('0x' + rawHx);
    const z = parseInt(parts[4], 10) || 1;
    let rem = null;
    for (const r of this.remotesByPrefix.values()) {
      if (String(r.hex || '').toUpperCase() === hex.toUpperCase()) {
        // Registered remotes ALREADY publish classified events on <prefix>/zone/<z>/event!
        // Ignoring milight/updates/<hex> here prevents updates (which arrives 2ms earlier) from double-firing!
        return true;
      }
    }
    if (!rem) rem = { hex, hex_id: hex, device_id: parseInt(hex.slice(2), 16) || 0, model: 'B8', name: hex, remote_type: parts[3] || 'fut089' };
    let act = null, val = undefined;
    if (d.hue !== undefined) { act = 'hue'; val = Number(d.hue); }
    else if (d.saturation !== undefined) { act = 'saturation'; val = Number(d.saturation); }
    else if (d.color_temp !== undefined || d.kelvin !== undefined) { act = 'kelvin'; val = Number(d.color_temp ?? d.kelvin); }
    else if (d.level !== undefined || d.brightness !== undefined) { act = 'brightness'; val = d.level !== undefined ? Number(d.level) : Math.round((Number(d.brightness) / 255) * 100); }
    else if (d.command) { const c = String(d.command).toLowerCase(); act = (c === 'white_mode' || c === 'set_white') ? 'set_white' : c; }
    else if (d.mode !== undefined) { act = 'mode'; val = Number(d.mode); }
    else if (d.state) { act = String(d.state).toUpperCase() === 'ON' ? 'on' : 'off'; }
    if (!act) return true;
    const now = Date.now();
    if (this._lastActionsRx && (now - (this._lastActionsRx.get(`${hex.toUpperCase()}:${z}`) || 0) < 950)) return true;
    const sig = `${hex.toUpperCase()}:${z}:${act}:${val}`;
    if (!this._rawDedup) this._rawDedup = new Map();
    if (now - (this._rawDedup.get(sig) || 0) < 220) return true;
    this._rawDedup.set(sig, now);
    const mark = this.uiTxMarks.get(`${hex.toUpperCase()}:${z}`) || this.uiTxMarks.get(`${hex}:${z}`);
    if (mark && (now - mark.ts < 950)) return true;
    const normPct = act === 'brightness' && val !== undefined ? Math.max(0, Math.min(100, val <= 25 ? 0 : Math.round(((val - 25) / 73) * 100))) : undefined;
    this._dispatchClassifiedEvent(rem, z, act, val, normPct, 'rf', 'single', topic, {});
    return true;
  }

  _onRemoteEvent(topic, payload) {
    if (topic.includes('/updates/')) { this._onHubRawUpdate(topic, payload); return; }
    const match = topic.match(/^(.*)\/zone\/(\d+)\/event$/);
    if (!match) return;
    const [, prefix, zStr] = match;
    const rem = this.remotesByPrefix.get(prefix) || { hex: '0x????', model: 'Remote', name: prefix, prefix };
    const z = parseInt(zStr, 10);
    let data;
    try { data = JSON.parse(payload); } catch (_) { data = { action: String(payload).trim() }; }
    let rawActHold = String(data.action || data.command || '').toLowerCase();
    if (rawActHold.endsWith('_hold')) {
      rawActHold = rawActHold.slice(0, -5);
      data.gesture = 'long';
    }
    const act = rawActHold;
    const val = (data.value !== undefined) ? Number(data.value) : undefined;

    const mark = this.uiTxMarks.get(`${rem.hex}:${z}`);
    const isUiEcho = Boolean(data.source === 'virtual' || data.source === 'ui' || (mark && (Date.now() - mark.ts < 1100)));
    const srcKind = isUiEcho ? 'ui' : 'rf';
    if (srcKind === 'rf' && rem && rem.hex) {
      if (!this._lastActionsRx) this._lastActionsRx = new Map();
      this._lastActionsRx.set(`${String(rem.hex).toUpperCase()}:${z}`, Date.now());
    }
    if (!this.seen255ByType) this.seen255ByType = new Set(['fut089', 'rgb_cct', 'rgbw', 'fut100']);
    if (srcKind === 'rf' && act === 'brightness' && val !== undefined && val > 100 && rem.remote_type) {
      this.seen255ByType.add(rem.remote_type);
    }
    const is100Scale = (act === 'level') || (srcKind === 'rf' && rem.remote_type && !this.seen255ByType.has(rem.remote_type) && (val === undefined || val <= 100));
    const effVal = (isUiEcho && mark && mark.uiPct !== undefined && (act === 'brightness' || act === 'level')) ? mark.uiPct : val;
    const normAct = (act === 'level') ? 'brightness' : act;
    const normPct = (normAct === 'brightness' && effVal !== undefined) ? sliderToFullPct(effVal, srcKind, is100Scale) : undefined;

    const hubGesture = data.gesture ? String(data.gesture).toLowerCase() : null;
    const extraMeta = {
      segment: data.segment ? Number(data.segment) : 0,
      segmentsTotal: data.segments_total ? Number(data.segments_total) : 0,
      label: data.label ? String(data.label) : ''
    };

    // If ESP32 Hub Stage 3A already classified gesture or segmented slice/slot, dispatch immediately!
    if (hubGesture || /^(hue|cct|sat|bri)_seg_\d+$/.test(normAct)) {
      const pendOff = this.tapTrackers.get(`${rem.hex}:${z}:off`);
      if (normAct === 'night_mode' && pendOff && pendOff.timer) {
        clearTimeout(pendOff.timer);
        this.tapTrackers.delete(`${rem.hex}:${z}:off`);
      }
      this._dispatchClassifiedEvent(rem, z, normAct, val, normPct, srcKind, hubGesture || 'single', topic, extraMeta);
      return;
    }

    // Fallback local classifier for older Hub firmware without data.gesture
    const gCfg = rem.gestures || { short: true, long: true, double: false, triple: false, window_ms: 360 };
    if (normAct === 'night_mode') {
      const pendOff = this.tapTrackers.get(`${rem.hex}:${z}:off`);
      if (pendOff && pendOff.timer) { clearTimeout(pendOff.timer); this.tapTrackers.delete(`${rem.hex}:${z}:off`); }
      if (gCfg.long === false) return;
      this._dispatchClassifiedEvent(rem, z, 'night_mode', val, normPct, srcKind, 'long', topic, extraMeta);
      return;
    }

    const TAP_ELIGIBLE = new Set(['on', 'off', 'mode_speed_up', 'mode_speed_down', 'set_white']);
    if (TAP_ELIGIBLE.has(normAct)) {
      if (!gCfg.double && !gCfg.triple) {
        if (gCfg.short === false) return;
        this._dispatchClassifiedEvent(rem, z, normAct, val, normPct, srcKind, 'single', topic, extraMeta);
        return;
      }
      const key = `${rem.hex}:${z}:${normAct}`;
      const now = Date.now();
      let tr = this.tapTrackers.get(key);
      if (tr) {
        if (srcKind === 'rf' && (now - tr.lastTs) < 380) { tr.lastTs = now; return; }
        clearTimeout(tr.timer);
        tr.count = Math.min(gCfg.triple ? 3 : 2, tr.count + 1);
        tr.lastTs = now;
        tr.srcKind = srcKind;
      } else {
        tr = { count: 1, lastTs: now, srcKind };
        this.tapTrackers.set(key, tr);
      }
      tr.timer = setTimeout(() => {
        this.tapTrackers.delete(key);
        const gesture = tr.count === 1 ? 'single' : (tr.count === 2 ? 'double' : 'triple');
        this._dispatchClassifiedEvent(rem, z, normAct, val, normPct, tr.srcKind, gesture, topic, extraMeta);
      }, Number(gCfg.window_ms) || 360);
      return;
    }

    this._dispatchClassifiedEvent(rem, z, normAct, val, normPct, srcKind, 'single', topic, extraMeta);
  }

  _dispatchClassifiedEvent(rem, z, normAct, val, normPct, srcKind, gesture, topic, extraMeta = {}) {
    const remHint = `${rem.name || ''} ${rem.model || ''} ${rem.visual_model || ''}`.toUpperCase();
    if (srcKind === 'rf' && (remHint.includes('HPS1') || remHint.includes('PRESENCE'))) {
      const isOcc = normAct !== 'off' && normAct !== 'night_mode';
      this.applyExternalPatch('lounge_hps1', { detected: isOcc }, 'rf');
      if (isOcc) this.applyExternalPatch('lounge_cove', { on: true }, 'rf');
    } else if (srcKind === 'rf' && (remHint.includes('PIR1') || remHint.includes('MOTION'))) {
      const isMot = normAct !== 'off' && normAct !== 'night_mode';
      this.applyExternalPatch('entry_pir1', { detected: isMot }, 'rf');
      if (isMot) this.applyExternalPatch('z0_driveway', { on: true }, 'rf');
    }
    const gestureAction = (gesture === 'double' || gesture === 'triple') ? `${normAct}_${gesture}` : normAct;
    this.lastEvent = {
      ts: new Date().toISOString(), source: srcKind,
      remoteName: rem.name, device_id: rem.device_id || parseInt(String(rem.hex || '0').replace(/^0x/i, ''), 16) || 0,
      hex: rem.hex, model: rem.model, zone: z, rawAct: normAct, action: normAct, gesture, gestureAction,
      segment: extraMeta.segment || 0, segmentsTotal: extraMeta.segmentsTotal || 0, label: extraMeta.label || '',
      value: val, pct: normPct, topic
    };
    if (this.mqtt) this.mqtt.publish('milight/ha_events', JSON.stringify(this.lastEvent), false);

    const linkedList = (this.hubLinksByPhysHex && this.hubLinksByPhysHex.get(String(rem.hex || '').toUpperCase())) || [];
    if (!this._capLiftLock) this._capLiftLock = new Map();
    const checkFingerLiftAllowed = (lockKey, isContinuousSlider) => {
      if (srcKind !== 'rf' || isContinuousSlider) return true;
      const nowMs = Date.now();
      const st = this._capLiftLock.get(lockKey);
      // Hub flushes state ~550ms mid-touch on capacitive wheels! Requiring 700ms of silence
      // (and >=650ms since last fire) guarantees 1 tap = strictly +1 step with ZERO double-jumps!
      if (st) {
        const gap = nowMs - st.lastSeen;
        const sinceFire = nowMs - st.firedAt;
        st.lastSeen = nowMs;
        if (gap < 700 || sinceFire < 650 || gesture === 'long') {
          return false;
        }
      }
      this._capLiftLock.set(lockKey, { firedAt: nowMs, lastSeen: nowMs });
      return true;
    };

    const CONTINUOUS_RAW = new Set(['hue', 'brightness', 'kelvin', 'color_temp', 'saturation']);
    const SLIDER_SEGS_3DB8 = new Set(['hue_seg_1', 'hue_seg_2', 'hue_seg_6', 'brightness']);
    const rawAllowed = checkFingerLiftAllowed(`raw:${String(rem.hex || '').toUpperCase()}:${z}:${normAct}`, CONTINUOUS_RAW.has(normAct));

    let touched = [];
    if (srcKind === 'rf' && linkedList.length) {
      this.lastEvent.linkedTargets = [];
      for (const lr of linkedList) {
        const mappedAct = this._mapLinkedSegment(lr, normAct, val, z);
        if (mappedAct === '__deadzone__') continue;
        let segSliderVal = val;
        const fPads = (lr.facia && lr.facia.pads) || {};
        const pCfg = fPads[mappedAct] || {};
        const lrHexUp = String(lr.hex_id || '').toUpperCase();
        const isSliderPad = Boolean(
          pCfg.segmentMode === 'slider' ||
          (lrHexUp === '0X3DB8' && SLIDER_SEGS_3DB8.has(mappedAct)) ||
          (!mappedAct.includes('_seg_') && CONTINUOUS_RAW.has(mappedAct))
        );
        if (pCfg.segmentMode === 'slider' && mappedAct.startsWith('hue_seg_') && val !== undefined) {
          const n = Math.max(2, Number((lr.touch_zones && lr.touch_zones.hue_ring && lr.touch_zones.hue_ring.segments) || 6));
          const span = 360 / n;
          const deg = ((248 - Number(val)) % 360 + 360) % 360;
          const segIdx = Math.max(0, Number(mappedAct.split('_').pop()) - 1);
          const guardD = Math.min(4.5, span * 0.08);
          const sDeg = Number((lr.touch_zones && lr.touch_zones.hue_ring && lr.touch_zones.hue_ring.offset_deg) || 0) + segIdx * span + guardD;
          const activeSpan = Math.max(10, span - guardD * 2);
          let relDeg = ((deg - sDeg) % 360 + 360) % 360;
          if (relDeg > 270) relDeg = 0; // slightly before sDeg -> snap cleanly to start (0%)
          else if (relDeg > activeSpan) relDeg = activeSpan; // slightly past end -> snap cleanly to end (100%)
          const rawFrac = Math.max(0, Math.min(1, relDeg / activeSpan));
          // 18% end-cap snap zones so user effortlessly reaches crisp 0% and 100%!
          const frac = rawFrac <= 0.18 ? 0 : (rawFrac >= 0.82 ? 1 : ((rawFrac - 0.18) / 0.64));
          const sMin = Number(pCfg.sliderMin ?? 0), sMax = Number(pCfg.sliderMax ?? 100);
          segSliderVal = Math.round(sMin + frac * (sMax - sMin));
        }
        this.lastEvent.linkedTargets.push({
          device_id: lr.device_id,
          hex: lr.hex_id,
          action: mappedAct,
          value: segSliderVal,
          label: pCfg.label || mappedAct
        });
        this.lastEvent.action = pCfg.label ? `${pCfg.label}` : mappedAct;
        if (segSliderVal !== undefined) this.lastEvent.pct = segSliderVal;
        const surfaceLockKey = /^(sat|cct)_seg_/.test(mappedAct) ? `lnk:${lrHexUp}:${z}:left_bar_toggle` : (/^hue_seg_/.test(mappedAct) && !isSliderPad ? `lnk:${lrHexUp}:${z}:wheel_step` : `lnk:${lrHexUp}:${z}:${mappedAct}`);
        if (checkFingerLiftAllowed(surfaceLockKey, isSliderPad)) {
          const extraTouched = this._applySandboxMappedAction(lr.hex_id, z, mappedAct, segSliderVal, normPct, gesture);
          for (const d of extraTouched) {
            if (!touched.some((x) => x.id === d.id)) touched.push(d);
          }
        }
      }
    } else if (rawAllowed) {
      touched = this._applySandboxMappedAction(rem.hex, z, normAct, val, normPct, gesture);
    }
    const firedRules = rawAllowed ? this._executeMatchingRealRules(rem.hex, z, normAct, val, normPct, gesture) : [];
    this._broadcastSse('rf_event', { event: this.lastEvent, updated: touched, firedRules });
  }

  _applyShowcaseMultimodal(remoteHex, z, act, val, touch, gesture, normPct) {
    const hx = String(remoteHex || '').toUpperCase();
    if (hx !== '0X3DB0' && hx !== '0X3DB4' && hx !== '0X3DB8') return null;
    if (!this.multiStepMap) this.multiStepMap = new Map();
    const stepOrToggle = (key, maxSteps, applyStepFn, offFn) => {
      // Pure single-tap cycle: 1 -> 2 -> ... -> maxSteps -> OFF (step 0) -> 1!
      const total = maxSteps + (typeof offFn === 'function' ? 1 : 0);
      const cur = this.multiStepMap.get(key) || 0;
      const next = (cur + 1) % total;
      this.multiStepMap.set(key, next);
      if (next === 0 && typeof offFn === 'function') {
        offFn();
      } else {
        applyStepFn(next, maxSteps);
      }
    };

    // 0x3DB8: B8 Petal Zone-1 Whole 3D Smart Home Hybrid!
    if (hx === '0X3DB8') {
      if (z === 1 || z === 0) {
        if (act === 'hue_seg_1') {
          const pos = (val !== undefined && val >= 0 && val <= 100) ? Math.round(Number(val)) : 100;
          touch('z1_curtains', { open: pos > 5, position: pos });
          return true;
        }
        if (act === 'hue_seg_2') {
          const pos = (val !== undefined && val >= 0 && val <= 100) ? Math.round(Number(val)) : 50;
          touch('z2_blinds', { open: pos > 5, position: pos });
          return true;
        }
        if (act === 'hue_seg_3') {
          const d = this.devices.get('z3_ac');
          const acSteps = [
            { hvacMode: 'cool', targetTemp: 18, fanPct: 90 },
            { hvacMode: 'cool', targetTemp: 20, fanPct: 65 },
            { hvacMode: 'cool', targetTemp: 22, fanPct: 45 },
            { hvacMode: 'heat', targetTemp: 25, fanPct: 60 },
            { hvacMode: 'heat', targetTemp: 27, fanPct: 85 }
          ];
          stepOrToggle('0X3DB8:ac', 5,
            (s) => touch('z3_ac', Object.assign({ active: true }, acSteps[s - 1])),
            () => touch('z3_ac', { active: false, hvacMode: 'off' })
          );
          return true;
        }
        if (act === 'hue_seg_4') {
          stepOrToggle('0X3DB8:fan', 5,
            (s) => touch('z4_fan', { active: true, speed: s * 20 }),
            () => touch('z4_fan', { active: false, speed: 0 })
          );
          return true;
        }
        if (act === 'hue_seg_5') {
          const d = this.devices.get('z5_radiator');
          stepOrToggle('0X3DB8:rad', 4,
            (s) => touch('z5_radiator', { active: true, hvacMode: 'heat', valvePct: s * 25, targetTemp: 18 + s * 2 }),
            () => touch('z5_radiator', { active: false, hvacMode: 'off', valvePct: 0 })
          );
          return true;
        }
        if (act === 'hue_seg_6') {
          const flw = (val !== undefined && val >= 0 && val <= 100) ? Math.round(Number(val)) : 85;
          touch('z8_sprinklers', { active: flw > 5, flowPct: flw });
          return true;
        }
        if (act === 'sat_seg_2') {
          const g = this.devices.get('z6_garage');
          touch('z6_garage', { open: !g.open, position: !g.open ? 100 : 0 });
          return true;
        }
        if (act === 'sat_seg_1') {
          const g = this.devices.get('z7_gate');
          touch('z7_gate', { open: !g.open, position: !g.open ? 100 : 0 });
          return true;
        }
        if (act === 'brightness' && normPct !== undefined) {
          const bri = Math.max(5, Math.min(100, Math.round(normPct)));
          touch('z0_driveway', { on: bri > 6, bri });
          return true;
        }
        if (act === 'set_white') {
          touch('scene_mode', { scene: 'day', on: false });
          touch('z0_driveway', { on: true, bri: 100, ct: 220, sat: 0, colorMode: 'ct', presetName: 'Daylight' });
          return true;
        }
        if (act === 'mode_speed_down') {
          const c = this.devices.get('z1_curtains');
          touch('z1_curtains', { open: !(c.position > 10), position: c.position > 10 ? 0 : 100 });
          return true;
        }
        if (act === 'mode_speed_up') {
          const f = this.devices.get('z4_fan');
          touch('z4_fan', { active: !f.active, speed: !f.active ? 75 : 0 });
          return true;
        }
        if (act === 'on' || act === 'off' || act === 'night_mode') {
          return 'master_override';
        }
      }
    }

    // Left 3-Slot Scene Strip on 0x3DB0 (Day / Sunset / Party)
    if (act === 'sat_seg_1') { touch('scene_mode', { scene: 'day', on: false }); touch('z0_driveway', { on: true, bri: 95, ct: 220, sat: 0, colorMode: 'ct', presetName: 'Daylight' }); return true; }
    if (act === 'sat_seg_2') { touch('scene_mode', { scene: 'sunset', on: true }); touch('z0_driveway', { on: true, bri: 88, hue: 30, sat: 90, colorMode: 'hs', presetName: 'Sunset Lounge' }); return true; }
    if (act === 'sat_seg_3') { touch('scene_mode', { scene: 'party', on: true }); return true; }

    // 0x3DB0 (1-Zone B0 Multi-Device Suite) & 0x3DB4 (4-Room Hybrid Top Strip)
    if (hx === '0X3DB0' || (hx === '0X3DB4' && /^hue_seg_[1-4]$/.test(act))) {
      if (act === 'hue_seg_1') {
        const d = this.devices.get('z4_fan');
        stepOrToggle(`${hx}:fan`, 6,
          (s) => touch('z4_fan', { active: true, speed: Math.round((s / 6) * 100) }),
          () => touch('z4_fan', { active: !d.active, speed: !d.active ? 65 : 0 })
        );
        return true;
      }
      if (act === 'hue_seg_2') {
        const d = this.devices.get('z1_curtains');
        stepOrToggle(`${hx}:curt`, 4,
          (s) => touch('z1_curtains', { open: true, position: s * 25 }),
          () => touch('z1_curtains', { open: !(d.position > 5), position: d.position > 5 ? 0 : 100 })
        );
        return true;
      }
      if (act === 'hue_seg_3') {
        const d = this.devices.get('z2_blinds');
        stepOrToggle(`${hx}:blind`, 4,
          (s) => touch('z2_blinds', { open: true, position: s * 25 }),
          () => touch('z2_blinds', { open: !(d.position > 5), position: d.position > 5 ? 0 : 100 })
        );
        return true;
      }
      if (act === 'hue_seg_4') {
        const d = this.devices.get('z3_ac');
        const acSteps = [
          { hvacMode: 'cool', targetTemp: 18, fanPct: 90 },
          { hvacMode: 'cool', targetTemp: 20, fanPct: 65 },
          { hvacMode: 'cool', targetTemp: 22, fanPct: 45 },
          { hvacMode: 'heat', targetTemp: 25, fanPct: 60 },
          { hvacMode: 'heat', targetTemp: 27, fanPct: 85 }
        ];
        stepOrToggle(`${hx}:ac`, 5,
          (s) => touch('z3_ac', Object.assign({ active: true }, acSteps[s - 1])),
          () => touch('z3_ac', { active: false, hvacMode: 'off' })
        );
        return true;
      }
      if (hx === '0X3DB0') {
        if (act === 'hue_seg_5') {
          const d = this.devices.get('z5_radiator');
          stepOrToggle('0X3DB0:rad', 4,
            (s) => touch('z5_radiator', { active: true, hvacMode: 'heat', valvePct: s * 25, targetTemp: 18 + s * 2 }),
            () => touch('z5_radiator', { active: false, hvacMode: 'off', valvePct: 0 })
          );
          return true;
        }
        if (act === 'hue_seg_6') {
          const drv = this.devices.get('z0_driveway');
          const moods = [
            { presetName: 'Warm 2700K', colorMode: 'ct', ct: 345, sat: 0, hue: 36, bri: 85 },
            { presetName: 'Crisp 4000K', colorMode: 'ct', ct: 220, sat: 0, hue: 200, bri: 95 },
            { presetName: 'Amber Gold', colorMode: 'hs', ct: 290, sat: 92, hue: 34, bri: 90 },
            { presetName: 'Ocean Cyan', colorMode: 'hs', ct: 220, sat: 90, hue: 190, bri: 88 },
            { presetName: 'Royal Violet', colorMode: 'hs', ct: 290, sat: 88, hue: 280, bri: 90 }
          ];
          stepOrToggle('0X3DB0:drv', 5,
            (s) => touch('z0_driveway', Object.assign({ on: true, presetIdx: s - 1 }, moods[s - 1])),
            () => touch('z0_driveway', { on: !drv.on })
          );
          return true;
        }
        // Bottom R / G / B buttons on B0 mapped to Garage (val=0), Gate (val=120), Lawn Sprinklers (val=240)!
        if (act === 'hue' && (val === 0 || val === 120 || val === 240)) {
          if (val === 0)   { const g = this.devices.get('z6_garage');     touch('z6_garage',     { open: !g.open, position: !g.open ? 100 : 0 }); return true; }
          if (val === 120) { const g = this.devices.get('z7_gate');       touch('z7_gate',       { open: !g.open, position: !g.open ? 100 : 0 }); return true; }
          if (val === 240) { const s = this.devices.get('z8_sprinklers'); touch('z8_sprinklers', { active: !s.active, flowPct: !s.active ? 85 : 0 }); return true; }
        }
        // All On / Lockdown on 1-zone B0
        if (act === 'on' || act === 'off' || act === 'night_mode') {
          return 'master_override';
        }
      }
    }
    return null;
  }

  _applySandboxMappedAction(remoteHex, z, act, val, normPct, gesture = 'single') {
    if (!this.routing.sandboxEnabled) return [];
    const changed = [];
    const touch = (id, patch) => {
      const dev = this.devices.get(id);
      if (!dev) return;
      Object.assign(dev, patch);
      this._publishTwinState(dev);
      this.emit('deviceUpdated', dev, 'rf');
      changed.push(dev);
    };

    const scRes = this._applyShowcaseMultimodal(remoteHex, z, act, val, touch, gesture, normPct);
    if (scRes === true) return changed;
    if (scRes === 'master_override') z = 0;

    if (act === 'mode' || act === 'next_mode') {
      const sc = this.devices.get('scene_mode');
      const nextScene = SCENE_ORDER[(SCENE_ORDER.indexOf(sc.scene) + 1) % SCENE_ORDER.length];
      touch('scene_mode', { scene: nextScene, on: nextScene !== 'day' });
      return changed;
    }

    const targets = this._resolveSandboxTargets(remoteHex, z);
    const zoneHasFan = targets.some((tid) => {
      const d = this.devices.get(tid);
      return d && d.kind === 'fan';
    });

    // Multi-function S+ / S- Auxiliary Button Demo (Short / Double / Triple Tap!)
    if ((act === 'mode_speed_up' || act === 'mode_speed_down') && !zoneHasFan) {
      const drv = this.devices.get('z0_driveway');
      if (drv) {
        const PRESETS = [
          { presetName: 'Warm 2700K',  colorMode: 'ct', ct: 345, sat: 0,  hue: 36,  bri: 85 },
          { presetName: 'Crisp 4000K', colorMode: 'ct', ct: 220, sat: 0,  hue: 200, bri: 95 },
          { presetName: 'Amber Gold',  colorMode: 'hs', ct: 290, sat: 92, hue: 34,  bri: 90 },
          { presetName: 'Ocean Cyan',  colorMode: 'hs', ct: 220, sat: 90, hue: 190, bri: 88 },
          { presetName: 'Sunset Rose', colorMode: 'hs', ct: 290, sat: 88, hue: 315, bri: 88 }
        ];
        if (act === 'mode_speed_up') {
          if (gesture === 'double') {
            touch('z0_driveway', { on: true, bri: 100, sat: 0, ct: 200, colorMode: 'ct', presetName: '2x Welcome 100%' });
          } else if (gesture === 'triple') {
            touch('z0_driveway', { on: true, bri: 100, presetName: '3x Party Chase' });
            touch('scene_mode', { scene: 'party', on: true });
          } else {
            touch('z0_driveway', { on: !drv.on });
          }
        } else {
          const step = gesture === 'double' ? 2 : 1;
          const nextIdx = ((drv.presetIdx || 0) + step) % PRESETS.length;
          touch('z0_driveway', Object.assign({ on: true, presetIdx: nextIdx }, PRESETS[nextIdx]));
        }
      }
      return changed;
    }

    for (const tid of targets) {
      if (tid === 'master_all') {
        if (act === 'on' && gesture === 'double') {
          touch('z1_curtains', { position: 50, open: true });
          touch('z2_blinds',   { position: 50, open: true });
          touch('z0_driveway', { on: true, bri: 75, presetName: '2x Louver 50%' });
        } else if (act === 'on' && gesture === 'triple') {
          touch('scene_mode',  { scene: 'sunset', on: true });
          touch('z1_curtains', { position: 65, open: true });
          touch('z0_driveway', { on: true, colorMode: 'hs', hue: 32, sat: 90, bri: 90, presetName: '3x Sunset Lounge' });
        } else if (act === 'off') {
          touch('z0_driveway',   { on: false });
          touch('z1_curtains',   { position: 0, open: false });
          touch('z2_blinds',     { position: 0, open: false });
          touch('z3_ac',         { active: false, hvacMode: 'off' });
          touch('z4_fan',        { active: false, speed: 0 });
          touch('z5_radiator',   { active: false, hvacMode: 'off', valvePct: 0 });
          touch('z6_garage',     { open: false, position: 0 });
          touch('z7_gate',       { open: false, position: 0 });
          touch('z8_sprinklers', { active: false, flowPct: 0 });
        } else if (act === 'on') {
          touch('z0_driveway',   { on: true });
          touch('z1_curtains',   { position: 100, open: true });
          touch('z2_blinds',     { position: 100, open: true });
          touch('z3_ac',         { active: true, hvacMode: 'cool' });
          touch('z4_fan',        { active: true, speed: 60 });
        } else if (act === 'night_mode') {
          touch('z0_driveway',   { on: true, bri: 15, sat: 0, ct: 360, colorMode: 'ct', presetName: 'Hold: Night 15%' });
          touch('z1_curtains',   { position: 0, open: false });
          touch('z2_blinds',     { position: 0, open: false });
          touch('z6_garage',     { open: false, position: 0 });
          touch('z7_gate',       { open: false, position: 0 });
          touch('z8_sprinklers', { active: false, flowPct: 0 });
          touch('scene_mode',    { scene: 'night', on: true });
        }
      } else {
        this._driveSingleVirtualTarget(tid, act, val, touch, normPct, gesture);
      }
    }
    return changed;
  }

  _driveSingleVirtualTarget(tid, act, val, touch, normPct, gesture = 'single') {
    const devCheck = this.devices.get(tid);
    const segMatch = devCheck ? String(act).match(/^(hue|cct|sat|bri)_seg_(\d+)$/) : null;
    if (segMatch) {
      const surfKind = segMatch[1];
      const segIdx = Math.max(1, parseInt(segMatch[2], 10));
      const totalSegs = (this.lastEvent && this.lastEvent.segmentsTotal) ? Number(this.lastEvent.segmentsTotal) : (surfKind === 'hue' ? 6 : 4);
      const slotPct = totalSegs > 1 ? Math.round(((segIdx - 1) / (totalSegs - 1)) * 100) : 100;
      if (devCheck.kind === 'ac') {
        if (surfKind === 'hue') {
          const AC_MACROS = [
            { active: true, hvacMode: 'cool', targetTemp: 18, fanPct: 95 },
            { active: true, hvacMode: 'cool', targetTemp: 21, fanPct: 55 },
            { active: true, hvacMode: 'cool', targetTemp: 23, fanPct: 35 },
            { active: true, hvacMode: 'heat', targetTemp: 24, fanPct: 60 },
            { active: true, hvacMode: 'heat', targetTemp: 27, fanPct: 90 },
            { active: false, hvacMode: 'off', targetTemp: 21, fanPct: 0 }
          ];
          touch(tid, AC_MACROS[(segIdx - 1) % AC_MACROS.length]);
        } else {
          const t = Math.round(17 + (slotPct / 100) * 10);
          touch(tid, { active: true, targetTemp: t, hvacMode: t >= 23 ? 'heat' : 'cool' });
        }
        return;
      }
      if (['curtain', 'blind', 'garage', 'gate'].includes(devCheck.kind)) { touch(tid, { open: slotPct > 3, position: slotPct }); return; }
      if (devCheck.kind === 'fan') { touch(tid, { active: slotPct > 0, speed: slotPct }); return; }
      if (devCheck.kind === 'radiator') { touch(tid, { active: slotPct > 0, hvacMode: slotPct > 0 ? 'heat' : 'off', valvePct: slotPct, targetTemp: Math.round(18 + (slotPct / 100) * 10) }); return; }
      if (devCheck.kind === 'sprinkler') { touch(tid, { active: slotPct > 0, flowPct: slotPct }); return; }
      if (devCheck.kind === 'rgb_light') {
        if (surfKind === 'hue') {
          const hDeg = Math.round((((segIdx - 0.5) / totalSegs) * 360) % 360);
          touch(tid, { on: true, hue: hDeg, sat: 92, colorMode: 'hs', presetName: `Slice #${segIdx}` });
        } else {
          touch(tid, { on: slotPct > 0, bri: Math.max(15, slotPct), ct: Math.round(153 + (slotPct / 100) * 217), colorMode: 'ct' });
        }
        return;
      }
    }
    const dev = this.devices.get(tid);
    if (!dev) return;
    const pct = (normPct !== undefined) ? normPct : ((val !== undefined) ? sliderToFullPct(val, 'rf', false) : 100);
    if (['curtain','blind','garage','gate'].includes(dev.kind)) {
      const isShade = (dev.kind === 'curtain' || dev.kind === 'blind');
      if (act === 'on') {
        if (gesture === 'double') touch(tid, { open: true, position: isShade ? 50 : 25 });
        else if (gesture === 'triple') touch(tid, { open: true, position: isShade ? 75 : 55 });
        else touch(tid, { open: true, position: 100 });
      } else if (act === 'off') {
        if (gesture === 'double' && isShade) touch(tid, { open: true, position: 25 });
        else touch(tid, { open: false, position: 0 });
      } else if (act === 'night_mode') {
        touch(tid, { open: isShade, position: isShade ? 20 : 0 });
      } else if (act === 'set_white') {
        touch(tid, { open: true, position: 50 });
      } else if (act === 'brightness' && val !== undefined) {
        touch(tid, { open: pct > 2, position: pct });
      }
    } else if (dev.kind === 'ac') {
      if (act === 'on') {
        if (gesture === 'double') touch(tid, { active: true, hvacMode: 'cool', targetTemp: 16, fanPct: 100 });
        else if (gesture === 'triple') touch(tid, { active: true, hvacMode: 'heat', targetTemp: 27, fanPct: 90 });
        else touch(tid, { active: true, hvacMode: dev.hvacMode === 'off' ? 'cool' : dev.hvacMode });
      } else if (act === 'off') {
        touch(tid, { active: false, hvacMode: 'off' });
      } else if (act === 'night_mode') {
        touch(tid, { active: true, hvacMode: 'cool', targetTemp: 22, fanPct: 20 });
      } else if (act === 'brightness' && val !== undefined) {
        touch(tid, { active: pct > 0, hvacMode: dev.hvacMode === 'off' ? 'cool' : dev.hvacMode, fanPct: pct });
      } else if (act === 'hue' && val !== undefined) {
        const cool = val >= 140 && val <= 270;
        touch(tid, { active: true, hvacMode: cool ? 'cool' : 'heat', targetTemp: cool ? 19 : 25 });
      } else if ((act === 'color_temp' || act === 'kelvin' || act === 'saturation') && val !== undefined) {
        const cctPct = val > 100 ? Math.max(0, Math.min(100, Math.round(((val - 153) / 217) * 100))) : Math.max(0, Math.min(100, val));
        const t = Math.round(16 + (cctPct / 100) * 12);
        touch(tid, { active: true, targetTemp: t, hvacMode: t >= 23 ? 'heat' : 'cool' });
      }
    } else if (dev.kind === 'fan') {
      if (act === 'on') {
        if (gesture === 'double') touch(tid, { active: true, speed: 100 });
        else if (gesture === 'triple') touch(tid, { active: true, speed: 25 });
        else touch(tid, { active: true, speed: dev.speed > 0 ? dev.speed : 60 });
      } else if (act === 'off' || act === 'night_mode') {
        touch(tid, { active: false, speed: 0 });
      } else if (act === 'brightness' && val !== undefined) {
        touch(tid, { active: pct > 0, speed: pct });
      } else if (act === 'mode_speed_up') {
        touch(tid, { active: true, speed: gesture === 'double' ? 100 : Math.min(100, (dev.speed || 40) + 20) });
      } else if (act === 'mode_speed_down') {
        touch(tid, { active: true, speed: gesture === 'double' ? 20 : Math.max(15, (dev.speed || 40) - 20) });
      }
    } else if (dev.kind === 'radiator') {
      if (act === 'on') {
        if (gesture === 'double') touch(tid, { active: true, hvacMode: 'heat', valvePct: 100, targetTemp: 28 });
        else if (gesture === 'triple') touch(tid, { active: true, hvacMode: 'heat', valvePct: 35, targetTemp: 20 });
        else touch(tid, { active: true, hvacMode: 'heat', valvePct: 80, targetTemp: 24 });
      } else if (act === 'off') {
        touch(tid, { active: false, hvacMode: 'off', valvePct: 0 });
      } else if (act === 'night_mode') {
        touch(tid, { active: true, hvacMode: 'heat', valvePct: 25, targetTemp: 18 });
      } else if (act === 'brightness' && val !== undefined) {
        touch(tid, { active: pct > 0, hvacMode: pct > 0 ? 'heat' : 'off', valvePct: pct, targetTemp: Math.round(18 + (pct / 100) * 12) });
      }
    } else if (dev.kind === 'sprinkler') {
      if (act === 'on') {
        if (gesture === 'double') touch(tid, { active: true, flowPct: 100 });
        else if (gesture === 'triple') touch(tid, { active: true, flowPct: 40 });
        else touch(tid, { active: true, flowPct: 85 });
      } else if (act === 'off' || act === 'night_mode') {
        touch(tid, { active: false, flowPct: 0 });
      } else if (act === 'brightness' && val !== undefined) {
        touch(tid, { active: pct > 0, flowPct: pct });
      }
    } else if (dev.kind === 'rgb_light') {
      if (act === 'on') {
        if (gesture === 'double') touch(tid, { on: true, bri: 100, sat: 0, ct: 200, colorMode: 'ct', presetName: '2x Full White' });
        else if (gesture === 'triple') touch(tid, { on: true, bri: 95, sat: 90, hue: 280, colorMode: 'hs', presetName: '3x Royal Violet' });
        else touch(tid, { on: true });
      } else if (act === 'off') {
        touch(tid, { on: false });
      } else if (act === 'night_mode') {
        touch(tid, { on: true, bri: 15, sat: 0, ct: 360, colorMode: 'ct', presetName: 'Night 15%' });
      } else if (act === 'set_white') {
        touch(tid, { on: true, sat: 0, ct: 260, colorMode: 'ct', presetName: 'Pure White' });
      } else if (act === 'brightness' && val !== undefined) {
        touch(tid, { on: pct > 0, bri: pct });
      } else if (act === 'hue' && val !== undefined) {
        touch(tid, { on: true, hue: val, sat: 90, colorMode: 'hs', presetName: 'Hue ' + val + '°' });
      }
    }
  }

  _relayRfToHub(topic, payload) {
    // Lossless Physical B8 (0x4542) -> Main FUT089 (0x125C) passthrough relay
    try {
      if (!payload || !String(payload).trim()) return;
      const parts = String(topic || '').split('/');
      if (parts.length < 5) return;
      const srcHex = String(parts[2] || '').toUpperCase();
      const proto = String(parts[3] || 'fut089').toLowerCase();
      const grp = parts[4];
      const relays = (this.routing && Array.isArray(this.routing.rfRelays) && this.routing.rfRelays.length)
        ? this.routing.rfRelays
        : []; // Never default-enable software MQTT relay; ESP32 Hub zone_bridges handles 0x4542->0x125C natively without state-flush storms!
      for (const rl of relays) {
        if (rl.enabled === false) continue;
        if (String(rl.fromHex || '').toUpperCase() === srcHex) {
          if (rl.fromProto && String(rl.fromProto).toLowerCase() !== proto) continue;
          if (Array.isArray(rl.excludeZones) && rl.excludeZones.includes(Number(grp))) continue;
          const dstHex = String(rl.toHex || '').toUpperCase();
          if (!dstHex || dstHex === srcHex) continue; // Never self-relay a remote onto itself!
          if (String(topic || '').includes('/state/')) return; // Only relay inbound RF updates, never /state/ echoes!
          const now = Date.now();
          if (!this._lastRelayByZone) this._lastRelayByZone = new Map();
          const zKey = `${srcHex}:${grp}`;
          const prev = this._lastRelayByZone.get(zKey);
          if (prev && prev.payload === payload && (now - prev.ts) < 350) return;
          this._lastRelayByZone.set(zKey, { payload, ts: now });
          const outTopic = `milight/commands/${rl.toHex}/${rl.toProto || 'fut089'}/${grp}`;
          if (this.mqtt) {
            this.mqtt.publish(outTopic, payload, false);
            if (this.log && this.log.info) {
              this.log.info(`[RF-Relay] ${srcHex} (${proto} Z${grp}) -> ${outTopic} ${payload}`);
            }
          }
        }
      }
    } catch (_) {}
  }

  _readHbBridgeCreds() {
    try {
      const cfg = JSON.parse(fs.readFileSync(this.hbConfigPath, 'utf8'));
      return { port: Number(cfg.bridge?.port) || 51826, pin: String(cfg.bridge?.pin || '031-45-155') };
    } catch (_) { return { port: 51826, pin: '031-45-155' }; }
  }

  async listRealHomebridgeDevices() {
    const { port, pin } = this._readHbBridgeCreds();
    return new Promise((resolve) => {
      const req = http.request({ hostname: '127.0.0.1', port, path: '/accessories', method: 'GET', timeout: 2500, headers: { authorization: pin } }, (res) => {
        let b = ''; res.on('data', (c) => (b += c));
        res.on('end', () => {
          try {
            const j = JSON.parse(b), out = [];
            for (const acc of (j.accessories || [])) {
              let accName = '', serial = '';
              for (const s of (acc.services || [])) {
                for (const c of (s.characteristics || [])) {
                  if (c.description === 'Name' && !accName && typeof c.value === 'string') accName = c.value;
                  if (c.description === 'Serial Number' && typeof c.value === 'string') serial = c.value;
                }
              }
              if (serial.startsWith('TWIN-') || (accName && accName.startsWith('[Virtual]'))) continue;
              for (const s of (acc.services || [])) {
                const chars = s.characteristics || [];
                const findC = (desc) => chars.find((c) => c.description === desc);
                const onChar    = findC('On');
                const actChar   = findC('Active');
                const posChar   = findC('Target Position');
                const briChar   = findC('Brightness');
                const hueChar   = findC('Hue');
                const satChar   = findC('Saturation');
                const cctChar   = findC('Color Temperature');
                const rotChar   = findC('Rotation Speed');
                const swingChar = findC('Swing Mode');
                const thModeChar = findC('Target Heating Cooling State');
                const thTempChar = findC('Target Temperature');

                if (!onChar && !posChar && !actChar && !thTempChar) continue;
                const sName = findC('Configured Name') || findC('Name');
                const label = (sName && sName.value) ? String(sName.value) : (accName || `Accessory ${acc.aid}`);
                if (label === 'Learn' || label === 'Scan Frequency' || label === 'Alexa') continue;

                let kind = 'switch';
                if (thTempChar && thModeChar) kind = 'thermostat';
                else if (actChar && rotChar) kind = 'fan';
                else if (posChar) kind = 'cover';
                else if (briChar || hueChar || cctChar) kind = 'light';

                out.push({
                  key: `${acc.aid}:${s.iid}`,
                  aid: acc.aid,
                  name: label,
                  kind,
                  isAlexaInbound: serial.startsWith('ALX-IN-'),
                  onIid: onChar?.iid || null,
                  actIid: actChar?.iid || null,
                  posIid: posChar?.iid || null,
                  briIid: briChar?.iid || null,
                  hueIid: hueChar?.iid || null,
                  satIid: satChar?.iid || null,
                  cctIid: cctChar?.iid || null,
                  rotIid: rotChar?.iid || null,
                  swingIid: swingChar?.iid || null,
                  thModeIid: thModeChar?.iid || null,
                  thTempIid: thTempChar?.iid || null
                });
              }
            }
            resolve(out);
          } catch (_) { resolve([]); }
        });
      });
      req.on('error', () => resolve([])); req.on('timeout', () => { req.destroy(); resolve([]); }); req.end();
    });
  }

  _executeMatchingRealRules(remoteHex, z, act, val, normPct, gesture = 'single') {
    const fired = [];
    for (const rule of (this.routing.realRules || [])) {
      if (rule.enabled === false) continue;
      const rOk = (!rule.remoteHex || rule.remoteHex === '*' || String(rule.remoteHex).toUpperCase() === String(remoteHex).toUpperCase());
      const zOk = (rule.zone === '*' || Number(rule.zone) === Number(z));
      const gAct = (gesture === 'double' || gesture === 'triple') ? `${act}_${gesture}` : act;
      const aOk = (rule.control === '*' || rule.control === gAct || (gesture === 'single' && rule.control === act));
      if (rOk && zOk && aOk) { this.executeSingleRealRule(rule, act, val, normPct); fired.push(rule.name || rule.id); }
    }
    return fired;
  }

  executeSingleRealRule(rule, incomingAct, rawVal, normPct) {
    const pct = (normPct !== undefined) ? normPct : ((rawVal !== undefined) ? sliderToFullPct(rawVal, 'rf', false) : 100);
    const deg = (rawVal !== undefined) ? Math.max(0, Math.min(360, Number(rawVal))) : 0;
    const tpl = (s) => String(s || '').replace(/\{\{pct\}\}/g, String(pct)).replace(/\{\{hue\}\}/g, String(deg)).replace(/\{\{action\}\}/g, String(incomingAct || 'on'));

    if (rule.targetType === 'mqtt' && this.mqtt) {
      this.mqtt.publish(tpl(rule.mqttTopic), tpl(rule.mqttPayload || '{"state":"ON"}'), false);
    } else if (rule.targetType === 'ha_event' && this.mqtt) {
      const slug = String(rule.haEventSlug || 'remote_event').replace(/[^a-zA-Z0-9_-]/g, '_');
      this.mqtt.publish(`milight/ha_triggers/${slug}`, JSON.stringify({ event: slug, action: incomingAct, pct, ts: new Date().toISOString() }), false);
    } else if (rule.targetType === 'webhook' && rule.webhookUrl) {
      try {
        const u = new URL(tpl(rule.webhookUrl)), mod = u.protocol === 'https:' ? https : http;
        const body = tpl(rule.webhookBody || '{}');
        const req = mod.request({ hostname: u.hostname, port: u.port || 80, path: u.pathname + u.search, method: 'POST', timeout: 2500, headers: { 'Content-Type': 'application/json', "Connection": "close", 'Content-Length': Buffer.byteLength(body) } }, (r) => r.resume());
        req.on('error', () => {}); req.write(body); req.end();
      } catch (_) {}
    } else if (rule.targetType === 'homebridge_hap' && rule.hapTarget) {
      const { port, pin } = this._readHbBridgeCreds();
      const ht = rule.hapTarget, mode = rule.hapOperation || 'follow', chList = [];
      const aid = Number(ht.aid);
      const act = String(incomingAct || 'on').toLowerCase();
      this._hapRuntimeState = this._hapRuntimeState || {};
      const st = (this._hapRuntimeState[aid] = this._hapRuntimeState[aid] || { speed: 50, swing: 0, thMode: 2, tempC: 22 });

      if (ht.thTempIid && ht.thModeIid) {
        // Thermostat / Gree AC ("Andy"): On/Off, Brightness/CCT -> 16..30C, Mode -> cycle Cool(2)/Heat(1)/Auto(3)
        if (mode === 'close' || act === 'off') {
          chList.push({ aid, iid: Number(ht.thModeIid), value: 0 });
        } else if (act === 'mode' || act === 'speed_up' || act === 'speed_down') {
          st.thMode = st.thMode === 2 ? 1 : (st.thMode === 1 ? 3 : 2);
          chList.push({ aid, iid: Number(ht.thModeIid), value: st.thMode });
        } else if (act === 'brightness' || act === 'kelvin' || act === 'temperature' || act === 'hue') {
          const tempC = Math.max(16, Math.min(30, Math.round(16 + (pct / 100) * 14)));
          st.tempC = tempC;
          chList.push({ aid, iid: Number(ht.thModeIid), value: st.thMode || 2 });
          chList.push({ aid, iid: Number(ht.thTempIid), value: tempC });
        } else {
          chList.push({ aid, iid: Number(ht.thModeIid), value: st.thMode || 2 });
        }
      } else if (ht.actIid && ht.rotIid) {
        // Fanv2 ("Fan" 6-speed Tuya & "Bedroom Dyson"): Active(0/1), RotationSpeed(0..100), Mode -> Oscillation SwingMode
        if (mode === 'close' || act === 'off') {
          chList.push({ aid, iid: Number(ht.actIid), value: 0 });
        } else if (act === 'mode' && ht.swingIid) {
          st.swing = st.swing ? 0 : 1;
          chList.push({ aid, iid: Number(ht.actIid), value: 1 });
          chList.push({ aid, iid: Number(ht.swingIid), value: st.swing });
        } else if (act === 'speed_up' || act === 'speed_down') {
          st.speed = Math.max(17, Math.min(100, st.speed + (act === 'speed_up' ? 17 : -17)));
          chList.push({ aid, iid: Number(ht.actIid), value: 1 });
          chList.push({ aid, iid: Number(ht.rotIid), value: st.speed });
        } else if (act === 'brightness' || act === 'kelvin' || act === 'saturation') {
          st.speed = Math.max(10, Math.min(100, pct));
          chList.push({ aid, iid: Number(ht.actIid), value: 1 });
          chList.push({ aid, iid: Number(ht.rotIid), value: st.speed });
        } else if (act === 'night_mode') {
          st.speed = 17;
          chList.push({ aid, iid: Number(ht.actIid), value: 1 });
          chList.push({ aid, iid: Number(ht.rotIid), value: 17 });
        } else {
          chList.push({ aid, iid: Number(ht.actIid), value: 1 });
        }
      } else if (ht.posIid) {
        const tp = mode === 'open' ? 100 : (mode === 'close' ? 0 : (act === 'off' ? 0 : (act === 'on' ? 100 : pct)));
        chList.push({ aid, iid: Number(ht.posIid), value: tp });
      } else if (ht.onIid) {
        // Lightbulb ("Sonos Lamp" RGB-CCT, "Fan Light" CCT) & Switch/Outlet ("Fountain Pump")
        const v = mode === 'open' ? true : (mode === 'close' ? false : act !== 'off');
        chList.push({ aid, iid: Number(ht.onIid), value: v });
        if (v) {
          if (ht.briIid && act === 'brightness') {
            chList.push({ aid, iid: Number(ht.briIid), value: Math.max(1, pct) });
          } else if (act === 'night_mode') {
            if (ht.briIid) chList.push({ aid, iid: Number(ht.briIid), value: 5 });
            if (ht.cctIid) chList.push({ aid, iid: Number(ht.cctIid), value: 400 });
          } else if (act === 'hue' && ht.hueIid) {
            chList.push({ aid, iid: Number(ht.hueIid), value: deg });
            if (ht.satIid) chList.push({ aid, iid: Number(ht.satIid), value: 100 });
          } else if (act === 'saturation' && ht.satIid) {
            chList.push({ aid, iid: Number(ht.satIid), value: pct });
          } else if ((act === 'kelvin' || act === 'temperature' || act === 'set_white') && ht.cctIid) {
            const mired = act === 'set_white' ? 250 : Math.max(153, Math.min(454, Math.round(454 - (pct / 100) * (454 - 153))));
            if (ht.satIid) chList.push({ aid, iid: Number(ht.satIid), value: 0 });
            chList.push({ aid, iid: Number(ht.cctIid), value: mired });
          }
        }
      }
      if (chList.length) {
        const body = JSON.stringify({ characteristics: chList });
        const req = http.request({ hostname: '127.0.0.1', port, path: '/characteristics', method: 'PUT', timeout: 2500, headers: { authorization: pin, 'Content-Type': 'application/json', "Connection": "close", 'Content-Length': Buffer.byteLength(body) } }, (r) => r.resume());
        req.on('error', () => {}); req.write(body); req.end();
      }
    }
  }

  applyExternalPatch(id, patch, source = 'ui') {
    const dev = this.devices.get(id);
    if (!dev) return null;
    Object.assign(dev, patch);
    if (['curtain','blind','garage','gate'].includes(dev.kind)) {
      if (patch.open !== undefined && patch.position === undefined) dev.position = dev.open ? 100 : 0;
      if (patch.position !== undefined) dev.open = Number(dev.position) > 3;
    }
    this._publishTwinState(dev);
    this.emit('deviceUpdated', dev, source);
    this._broadcastSse('state_patch', { source, device: dev });
    return dev;
  }

  _onExternalSet(topic, payload) {
    const parts = topic.split('/'), id = parts[parts.length - 2];
    let patch = {};
    try { patch = JSON.parse(payload); } catch (_) {}
    this.applyExternalPatch(id, patch, 'mqtt_ha');
  }

  _publishTwinState(dev) { if (this.mqtt) this.mqtt.publish(`${this.twinBase}/${dev.id}/state`, JSON.stringify(dev), true); }
  getSnapshot() { return { devices: Array.from(this.devices.values()), remotes: Array.from(this.remotesByPrefix.values()), lastEvent: this.lastEvent, routing: this.routing }; }
  _broadcastSse(ev, obj) { const m = `event: ${ev}\ndata: ${JSON.stringify(obj)}\n\n`; for (const r of this.sseClients) { try { r.write(m); } catch (_) { this.sseClients.delete(r); } } }

  _startHttpServer() {
    const pubIndex = path.join(__dirname, 'twin3d.html');
    this.httpServer = http.createServer(async (req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
      const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const readJson = () => new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { try { r(JSON.parse(b || '{}')); } catch (_) { r({}); } }); });

      if (u.pathname === '/miboxer_catalog.js' || u.pathname === '/remote_studio.js' || u.pathname === '/three.min.js') {
        const fp = path.join(__dirname, '..', 'homebridge-ui', 'public', u.pathname.slice(1));
        fs.readFile(fp, (err, buf) => { if (err) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'Content-Type': 'application/javascript' }); res.end(buf); });
      } else if (req.method === 'POST' && (u.pathname === '/api/remotes' || u.pathname === '/api/remotes/upsert_cache')) {
        const b = await readJson();
        if (u.pathname === '/api/remotes') {
          const postStr = JSON.stringify(b), hu = new URL(`${this.hubUrl}/api/remotes`);
          const hReq = http.request({ hostname: hu.hostname, port: hu.port || 80, path: hu.pathname, method: 'POST', timeout: 2500, headers: { 'Content-Type': 'application/json', "Connection": "close", 'Content-Length': Buffer.byteLength(postStr) } }, (hr) => {
            hr.resume(); this._onRegistry(postStr);
            res.writeHead(200, { 'Content-Type': 'application/json', "Connection": "close" }); res.end('{"ok":true}');
          });
          hReq.on('error', (e) => { res.writeHead(500, { 'Content-Type': 'application/json', "Connection": "close" }); res.end(JSON.stringify({ error: e.message })); });
          hReq.write(postStr); hReq.end();
        } else {
          this._onRegistry(JSON.stringify(b));
          res.writeHead(200, { 'Content-Type': 'application/json', "Connection": "close" }); res.end('{"ok":true}');
        }
      } else if (req.method === 'GET' && u.pathname === '/api/remotes') {
        const reqHub = http.get(`${this.hubUrl}/api/remotes`, { timeout: 2000 }, (hRes) => {
          let b = ''; hRes.on('data', (c) => (b += c));
          hRes.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json', "Connection": "close" }); res.end(b || JSON.stringify(Array.from(this.remotesByPrefix.values()))); });
        });
        reqHub.on('error', () => { res.writeHead(200, { 'Content-Type': 'application/json', "Connection": "close" }); res.end(JSON.stringify(Array.from(this.remotesByPrefix.values()))); });
        reqHub.on('timeout', () => reqHub.destroy());
      } else if (req.method === 'GET' && u.pathname === '/api/stream') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
        res.write(`event: init\ndata: ${JSON.stringify(this.getSnapshot())}\n\n`);
        this.sseClients.add(res);
        req.on('close', () => this.sseClients.delete(res));
      } else if (u.pathname === '/api/twincraft/space') {
        if (req.method === 'POST') {
          const spaceDoc = await readJson();
          if (Array.isArray(spaceDoc.devices)) {
            for (const sd of spaceDoc.devices) {
              if (sd && sd.id) {
                this.devices.set(sd.id, Object.assign({}, this.devices.get(sd.id) || {}, sd));
                this._publishTwinState(this.devices.get(sd.id));
              }
            }
            this._broadcastSse('init', this.getSnapshot());
          }
          res.writeHead(200, { 'Content-Type': 'application/json', 'Connection': 'close' });
          res.end(JSON.stringify({ ok: true, schema: 'twincraft.space.v1', count: this.devices.size }));
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json', 'Connection': 'close' });
          res.end(JSON.stringify({
            schema: 'twincraft.space.v1',
            spaceId: 'milight-showcase-home',
            title: '3D Smart Home Remote Showcase',
            rooms: ['Living Room', 'Study', 'Bedroom', 'Hall / Bath', 'Garage', 'Driveway', 'Front Lawn', 'Entrance'],
            devices: Array.from(this.devices.values())
          }, null, 2));
        }
      } else if (req.method === 'GET' && u.pathname === '/api/state') {
        res.writeHead(200, { 'Content-Type': 'application/json', "Connection": "close" }); res.end(JSON.stringify(this.getSnapshot()));
      } else if (req.method === 'GET' && u.pathname === '/api/routing') {
        res.writeHead(200, { 'Content-Type': 'application/json', "Connection": "close" }); res.end(JSON.stringify({ routing: this.routing, factoryDefaults: FACTORY_SANDBOX_BINDINGS }));
      } else if (req.method === 'POST' && u.pathname === '/api/routing') {
        const b = await readJson();
        if (typeof b.sandboxEnabled === 'boolean') this.routing.sandboxEnabled = b.sandboxEnabled;
        if (Array.isArray(b.sandboxBindings)) this.routing.sandboxBindings = b.sandboxBindings;
        if (Array.isArray(b.realRules)) this.routing.realRules = b.realRules;
        this._saveRoutingStore();
        res.writeHead(200, { 'Content-Type': 'application/json', "Connection": "close" }); res.end(JSON.stringify({ ok: true, routing: this.routing }));
      } else if (req.method === 'POST' && u.pathname === '/api/routing/reset_defaults') {
        res.writeHead(200, { 'Content-Type': 'application/json', "Connection": "close" }); res.end(JSON.stringify({ ok: true, routing: this.resetSandboxDefaults() }));
      } else if (req.method === 'GET' && u.pathname === '/api/real_devices') {
        res.writeHead(200, { 'Content-Type': 'application/json', "Connection": "close" }); res.end(JSON.stringify({ devices: await this.listRealHomebridgeDevices() }));
      } else if (req.method === 'POST' && u.pathname === '/api/test_rule') {
        const b = await readJson(); if (b && b.rule) this.executeSingleRealRule(b.rule, b.rule.control === '*' ? 'on' : (b.rule.control || 'on'), 180);
        res.writeHead(200, { 'Content-Type': 'application/json', "Connection": "close" }); res.end(JSON.stringify({ ok: true }));
      } else if (req.method === 'GET' && (u.pathname === '/miboxer_catalog.js' || u.pathname === '/remote_studio.js')) {
        const jsFile = path.join(__dirname, u.pathname.slice(1));
        fs.readFile(jsFile, 'utf8', (err, jsTxt) => {
          if (err) { res.writeHead(404); res.end('// not found'); return; }
          res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(jsTxt);
        });
      } else if (req.method === 'OPTIONS' && u.pathname.startsWith('/api/')) {
        res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' });
        res.end();
      } else if (u.pathname === '/api/published_remote') {
        const map = this._loadPublishedRemotesStore();
        if (req.method === 'POST') {
          const obj = await readJson();
          this._savePublishedRemoteToDisk(obj);
          res.writeHead(200, { 'Content-Type': 'application/json', "Connection": "close", 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ ok: true, id: obj && obj.id }));
        } else {
          const qId = String(u.searchParams.get('id') || '').toUpperCase();
          const found = map.get(qId) || null;
          res.writeHead(found ? 200 : 404, { 'Content-Type': 'application/json', "Connection": "close", 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify(found || { error: 'not_found' }));
        }
      } else if (req.method === 'POST' && u.pathname === '/api/command') {
        const p = await readJson(), id = p.id; delete p.id;
        this.applyExternalPatch(id, p);
        res.writeHead(200, { 'Content-Type': 'application/json', "Connection": "close", 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ ok: true, device: this.devices.get(id) }));
      } else if (req.method === 'POST' && u.pathname === '/api/plumbing_doctor') {
        let body = ''; req.on('data', c => (body += c));
        req.on('end', async () => {
          try {
            const payload = JSON.parse(body || '{}');
            const op = String(payload.op || 'snapshot');
            const hubBase = String(this.hubUrl || 'http://192.168.7.121').replace(/\/+$/, '');
            const hReq = (path, method, obj) => new Promise((resolve, reject) => {
              const u2 = new URL(hubBase + path);
              const data = obj !== undefined ? JSON.stringify(obj) : null;
              const r2 = http.request({
                hostname: u2.hostname, port: u2.port || 80, path: u2.pathname + u2.search,
                method: method || 'GET', timeout: 4000,
                headers: data ? { 'Content-Type': 'application/json', 'Connection': 'close', 'Content-Length': Buffer.byteLength(data) } : { 'Connection': 'close' }
              }, (rs) => {
                let b = ''; rs.on('data', d => (b += d));
                rs.on('end', () => { try { resolve(JSON.parse(b)); } catch (_) { resolve({}); } });
              });
              r2.on('error', reject);
              r2.on('timeout', () => { r2.destroy(); reject(new Error('timeout')); });
              if (data) r2.write(data);
              r2.end();
            });
            let out = {};
            if (op === 'snapshot') {
              const [remotes, studio_meta, settings, about, last_seen] = await Promise.all([
                hReq('/api/remotes').catch(() => []),
                hReq('/api/remotes/studio_meta').catch(() => ({})),
                hReq('/settings').catch(() => ({})),
                hReq('/about').catch(() => ({})),
                hReq('/api/remotes/last_seen').catch(() => ({}))
              ]);
              this._hubZoneBridgeSources = new Set((settings.zone_bridges || []).map(b => Number(b.source_device_id)));
              out = { surface: 'homebridge', smartHomeAvailable: true, remotes, studio_meta, settings, about, last_seen, routing: this.routing };
            } else if (op === 'sniff') {
              const [about, last_seen] = await Promise.all([hReq('/about').catch(() => ({})), hReq('/api/remotes/last_seen').catch(() => ({}))]);
              out = { about, last_seen };
            } else if (op === 'save_remote') { out = await hReq('/api/remotes', 'POST', payload.remote || {}); }
            else if (op === 'save_meta') { out = await hReq('/api/remotes/studio_meta', 'POST', payload.meta || {}); }
            else if (op === 'save_settings') {
              out = await hReq('/settings', 'PUT', payload.settings || {});
              this._hubZoneBridgeSources = new Set(((payload.settings || {}).zone_bridges || []).map(b => Number(b.source_device_id)));
            } else if (op === 'save_routing') {
              this.routing = Object.assign(this.routing || {}, payload.routing || {});
              this._saveRouting();
              out = { ok: true, routing: this.routing };
            } else if (op === 'virtual_send') { out = await hReq('/api/remotes/virtual_send', 'POST', payload.cmd || {}); }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(out));
          } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: e.message }));
          }
        });
      } else if (req.method === 'POST' && u.pathname === '/api/virtual_send') {
        const p = await readJson();
        const devId = Number(p.device_id || 0), hex = '0x' + devId.toString(16).toUpperCase().padStart(4, '0'), z = Number(p.group_id ?? 1);
        this.uiTxMarks.set(`${hex}:${z}`, { ts: Date.now(), act: String(p.action || '').toLowerCase(), uiPct: p.value !== undefined ? Number(p.value) : null });
        const updated = this.executeLocalVirtualSend(p);
        res.writeHead(200, { 'Content-Type': 'application/json', "Connection": "close", 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ ok: true, updated }));
        if (devId > 0 && devId < 0x8A11) {
          try {
            const postStr = JSON.stringify({ device_id: devId, remote_type: p.remote_type || 'fut089', group_id: z, action: p.hub_action || p.action, value: p.value });
            const hu = new URL(`${this.hubUrl}/api/remotes/virtual_send`);
            const hReq = http.request({ hostname: hu.hostname, port: hu.port || 80, path: hu.pathname, method: 'POST', timeout: 1200, headers: { 'Content-Type': 'application/json', "Connection": "close", 'Content-Length': Buffer.byteLength(postStr) } }, (hr) => { hr.resume(); });
            hReq.on('error', () => {});
            hReq.write(postStr); hReq.end();
          } catch (_) {}
        }
      } else {
        fs.readFile(pubIndex, 'utf8', (err, html) => {
          if (err) { res.writeHead(200); res.end('MiLight Smart Twin Running'); return; }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store, no-cache, must-revalidate' }); res.end(html);
        });
      }
    });
    this.httpServer.on('error', () => {});
    this.httpServer.listen(this.httpPort, '0.0.0.0');
  }
}

module.exports = { SmartHomeTwinEngine, MiniMqttClient, DEFAULT_DEVICES, FACTORY_SANDBOX_BINDINGS, SCENE_ORDER };
