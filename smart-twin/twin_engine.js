'use strict';

const net = require('net');
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const { UniversalHapBinder } = require('./universal_hap_binder');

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
    this.hapBinder = new UniversalHapBinder({
      getPin: () => this._readHbBridgeCreds().pin,
      getMainPort: () => this._readHbBridgeCreds().port,
      getHbConfig: () => {
        try { return JSON.parse(fs.readFileSync(this.hbConfigPath, 'utf8')); } catch (_) { return {}; }
      },
      coalesceMs: 85,
      log: this.log
    });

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
  _getOrCreateTwinToken() {
    if (this._twinToken && this._twinToken.length >= 16) return this._twinToken;
    const tokPath = fs.existsSync('/var/lib/homebridge')
      ? path.join('/var/lib/homebridge', 'milight_twin_token')
      : path.join(__dirname, '.milight_twin_token');
    try {
      if (fs.existsSync(tokPath)) {
        const saved = String(fs.readFileSync(tokPath, 'utf8') || '').trim();
        if (saved.length >= 16) { this._twinToken = saved; return saved; }
      }
    } catch (_) {}
    const cryptoMod = require('crypto');
    this._twinToken = cryptoMod.randomBytes(18).toString('base64url');
    try { fs.writeFileSync(tokPath, this._twinToken, 'utf8'); } catch (_) {}
    return this._twinToken;
  }

  _renderTwinRemoteHtml(rem, token) {
    const safeTitle = String((rem && rem.name) || (rem && rem.baseModelId) || 'Virtual Remote').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const safeBase = String((rem && (rem.baseModelId || rem.model)) || 'FUT089').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const remJson = JSON.stringify(rem || {}).replace(/<\//g, '<\\/');
    const tokJson = JSON.stringify(String(token || ''));
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"/>
<title>${safeTitle} — MiBoxer Virtual Twin</title>
<style>
  html,body{margin:0;padding:0;width:100%;height:100dvh;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC",sans-serif;background:radial-gradient(circle at 50% 20%,#112a4a 0%,#061121 78%);color:#f8fafc;user-select:none;-webkit-tap-highlight-color:transparent}
  body.night{background:radial-gradient(circle at 50% 20%,#0a0f1c 0%,#02040a 80%)}
  .wrap{display:flex;flex-direction:column;flex:1 1 auto;width:100%;min-width:0;height:100dvh;padding:6px 8px calc(10px + env(safe-area-inset-bottom,0px));box-sizing:border-box;gap:6px;align-items:center;justify-content:space-between}
  .twin-ripple{position:fixed;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:999px;pointer-events:none;background:radial-gradient(circle,rgba(56,189,248,0.65) 0%,rgba(56,189,248,0) 70%);animation:twinRipple 180ms ease-out forwards;z-index:99}
  @keyframes twinRipple{from{transform:scale(0.35);opacity:0.95}to{transform:scale(1.65);opacity:0}}
  .hdr{width:100%;max-width:540px;min-height:36px;max-height:44px;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 10px;border-radius:14px;background:rgba(255,255,255,0.08);border:1px solid rgba(125,211,252,0.28);backdrop-filter:blur(12px);box-sizing:border-box;flex-shrink:0}
  .ttl{font-size:13.5px;font-weight:800;line-height:1.15;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .sub{font-size:10.5px;color:#94a3b8;font-family:monospace;line-height:1.1}
  .hdr-acts{display:inline-flex;align-items:center;gap:4px;flex-shrink:0}
  .bar{display:none;align-items:center;gap:6px;flex-wrap:wrap;justify-content:center;max-width:540px;width:100%;flex-shrink:0}
  .bar.is-open{display:flex}
  .btn{appearance:none;border:1px solid rgba(125,211,252,0.38);background:rgba(2,132,199,0.22);color:#e0f2fe;border-radius:999px;padding:4px 9px;font-size:11px;font-weight:700;cursor:pointer;min-height:28px;line-height:1}
  .btn.active{background:#0284c7;color:#fff;border-color:#38bdf8}
  .stage{position:relative;flex:1;width:100%;max-width:none!important;display:flex;align-items:center;justify-content:center;min-height:0;overflow:hidden}
  .layer{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;overflow:hidden}
  .layer svg{display:block;max-width:100%;max-height:100%}
  .foot{width:100%;max-width:540px;max-height:34px;padding:4px 10px;border-radius:10px;background:rgba(15,23,42,0.72);border:1px solid rgba(148,163,184,0.22);font-size:11px;text-align:center;color:#bae6fd;font-family:ui-monospace,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-sizing:border-box;flex-shrink:0}
  .relay{font-size:10px;padding:2px 7px;border-radius:999px;background:rgba(56,189,248,0.18);color:#bae6fd;border:1px solid rgba(56,189,248,0.35);white-space:nowrap}
  .cand-bar{display:none;align-items:center;justify-content:center;gap:5px;flex-wrap:wrap;max-width:540px;width:100%;flex-shrink:0;padding:2px 4px;box-sizing:border-box}
  .cand-bar.is-open{display:flex}
  .cand-lbl{font-size:10.5px;font-weight:800;color:#bae6fd;white-space:nowrap}
  .cand-btn{appearance:none;border:1px solid rgba(125,211,252,0.4);background:rgba(15,23,42,0.68);color:#e0f2fe;border-radius:999px;padding:4px 10px;font-size:11px;font-weight:800;cursor:pointer;min-height:28px;line-height:1}
  .cand-btn.active{background:#0284c7;color:#fff;border-color:#7dd3fc;box-shadow:0 0 0 1px rgba(125,211,252,0.45)}
  .order-cta{display:none;align-items:center;justify-content:center;gap:6px;max-width:540px;width:100%;min-height:44px;padding:8px 12px;border-radius:999px;background:linear-gradient(135deg,#0284c7,#0369a1);border:1px solid rgba(125,211,252,0.55);color:#fff;font-size:12px;font-weight:800;text-decoration:none;cursor:pointer;box-sizing:border-box;flex-shrink:0}
  .order-cta.is-open{display:inline-flex}
  .rot-clutch-bar{display:none;align-items:center;justify-content:center;gap:6px;flex-wrap:wrap;max-width:540px;width:100%;flex-shrink:0}
  .rot-clutch-bar.is-open{display:flex}
  .rot-clutch-btn{appearance:none;border:1.5px solid rgba(125,211,252,0.45);background:rgba(15,23,42,0.72);color:#e0f2fe;border-radius:999px;padding:6px 13px;font-size:11.5px;font-weight:800;cursor:pointer;min-height:36px;line-height:1;touch-action:manipulation;transition:background .15s,border-color .15s,box-shadow .15s}
  .rot-clutch-btn[aria-pressed="true"]{background:#0284c7;color:#fff;border-color:#7dd3fc;box-shadow:0 0 0 2px rgba(56,189,248,0.32)}
  .split-shell{display:flex;width:100%;height:100dvh;overflow:hidden;box-sizing:border-box}
  .split-3d-pane{display:none;position:relative;min-width:0;min-height:0;background:#071322;overflow:hidden}
  .split-3d-pane iframe{display:block;width:100%;height:100%;border:0;background:#071322}
  .split-3d-exit{position:absolute;bottom:10px;left:10px;z-index:20;appearance:none;border:1px solid rgba(125,211,252,0.45);background:rgba(15,23,42,0.86);color:#f8fafc;border-radius:999px;padding:5px 11px;font-size:11px;font-weight:800;cursor:pointer;min-height:30px;backdrop-filter:blur(10px)}
  body.is-3d-split .split-shell{display:grid;grid-template-columns:minmax(0,68fr) minmax(250px,32fr)}
  body.is-3d-split .split-3d-pane{display:block;border-right:1px solid rgba(125,211,252,0.28)}
  body.is-3d-split .wrap{width:100%;min-width:0;height:100dvh;padding:4px 6px calc(6px + env(safe-area-inset-bottom,0px));gap:4px}
  @media (orientation:landscape) and (max-height:520px){
    body.is-3d-split .split-shell{grid-template-columns:minmax(0,62fr) minmax(190px,38fr)!important}
    body.is-3d-split .hdr{padding:3px 7px;min-height:30px;max-height:34px}
    body.is-3d-split .ttl{font-size:11.5px}
    body.is-3d-split .sub{font-size:9.5px}
    body.is-3d-split .btn{min-height:24px;padding:2px 7px;font-size:10px}
    body.is-3d-split .rot-clutch-btn{min-height:30px;padding:4px 10px;font-size:10.5px}
    body.is-3d-split .foot{padding:2px 7px;font-size:10px;max-height:24px}
  }
  .mob-3d-gate{display:none;position:fixed;inset:0;z-index:200;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px;text-align:center;background:radial-gradient(circle at 50% 25%,rgba(2,132,199,0.28) 0%,rgba(6,17,33,0.96) 78%);backdrop-filter:blur(22px);-webkit-backdrop-filter:blur(22px);color:#f8fafc;box-sizing:border-box}
  .mob-3d-gate.is-open{display:flex}
  @keyframes twGateRot{0%,20%{transform:rotate(0deg)}50%,75%{transform:rotate(-90deg)}100%{transform:rotate(0deg)}}
  .mob-3d-gate-ico{animation:twGateRot 2.4s ease-in-out infinite;transform-origin:32px 32px}
</style>
<script src="/miboxer_catalog.js"></script>
</head>
<body>
<div class="split-shell" id="twinSplitShell">
<div class="split-3d-pane" id="twin3dPane">
  <button type="button" class="split-3d-exit" id="twin3dExitBtn">✕ Exit 3D</button>
  <iframe id="twin3dIframe" title="MiBoxer Estate 3D Smart Home" allow="autoplay; fullscreen"></iframe>
</div>
<div class="wrap">
  <div class="hdr">
    <div style="min-width:0;flex:1"><div class="ttl">${safeTitle}</div><div class="sub" id="subMeta">${safeBase}</div></div>
    <div class="hdr-acts" id="hdrActs">
      <span class="relay" id="relayBadge" style="display:none"></span>
    </div>
  </div>
  <div class="cand-bar" id="twinCandidateBar" data-twin-candidate-bar="1"></div>
  <div class="bar" id="twinToolbar"></div>
  <div class="stage" id="twinStage">
    <div class="layer" id="underLayer" style="display:none"></div>
    <div class="layer" id="overLayer"></div>
  </div>
  <a class="order-cta" id="twinOrderCta" data-twin-order-cta="1" href="#"></a>
  <div class="rot-clutch-bar" id="twinRotClutchBar"></div>
  <div id="twinActionHudHost" data-virtual-action-hud="1" style="width:100%;max-width:540px;flex-shrink:0"></div>
  <div class="foot" id="statusBar">Tap any button or slide to control live</div>
</div>
</div>
<div class="mob-3d-gate" id="twinRotateGate" data-mobile-3d-landscape-gate="1">
  <svg width="68" height="68" viewBox="0 0 64 64" fill="none" style="filter:drop-shadow(0 6px 16px rgba(2,132,199,0.5))">
    <g class="mob-3d-gate-ico">
      <rect x="20" y="10" width="24" height="44" rx="5" stroke="#7dd3fc" stroke-width="2.5" fill="rgba(14,116,144,0.28)"/>
      <circle cx="32" cy="48" r="2" fill="#e0f2fe"/>
    </g>
  </svg>
  <div id="twinGateTitle" style="font-size:18px;font-weight:800">Rotate phone to Landscape for 3D View</div>
  <div id="twinGateSub" style="font-size:12.5px;color:#cbd5e1;max-width:300px;line-height:1.45">3D Smart Home opens in a 62% 3D + 38% Remote split stage for effortless thumb control.</div>
  <button type="button" class="btn" id="twinGateBackBtn" style="min-height:42px;padding:0 18px;font-size:12.5px;font-weight:800;border-color:rgba(125,211,252,0.55)">← Back to Portrait Remote</button>
</div>
<script>
(function(){
  const REM = ${remJson};
  const TOK = ${tokJson};
  const Cat = window.MiBoxerCatalog;
  const SPI_EXCL = new Set(['B6','C6','C9','C10']);
  const initQ = new URLSearchParams(window.location.search);
  let twLang = (String(initQ.get('lang') || '').toLowerCase().startsWith('zh') || (String(localStorage.getItem('mlrs_ui_lang_v1') || '').toLowerCase().startsWith('zh') && !String(initQ.get('lang') || '').toLowerCase().startsWith('en'))) ? 'zh' : 'en';
  const twT = (en, zh) => twLang === 'zh' ? zh : en;
  function pulseFeedback(ev) {
    try { if (navigator.vibrate) navigator.vibrate(10); } catch (_) {}
    if (ev && typeof ev.clientX === 'number') {
      const rp = document.createElement('div');
      rp.className = 'twin-ripple';
      rp.style.left = ev.clientX + 'px'; rp.style.top = ev.clientY + 'px';
      document.body.appendChild(rp);
      setTimeout(() => rp.remove(), 200);
    }
  }
  const sub = document.getElementById('subMeta');
  const relayEl = document.getElementById('relayBadge');
  if (relayEl && REM.relayTargetHex) { relayEl.style.display = 'inline-flex'; relayEl.textContent = '⇄ ' + REM.relayTargetHex; }
  function resolveMod(mid) {
    const up = String(mid || 'FUT089').trim().toUpperCase();
    return (Cat && Cat.MODELS && (Cat.MODELS.find(m => m.id === up && !m.isCustom) || Cat.MODELS.find(m => m.id === up) || Cat.MODELS[0])) || { id: up, zones: REM.num_zones || 8 };
  }
  function buildCandidateList() {
    const out = [];
    const seen = new Set();
    const q = new URLSearchParams(window.location.search);
    const qCands = (q.get('candidates') || '').split(',').map(x => x.trim().toUpperCase()).filter(Boolean);
    const srcCands = Array.isArray(REM.candidateModels) && REM.candidateModels.length ? REM.candidateModels
      : (REM.facia && Array.isArray(REM.facia.candidateModels) ? REM.facia.candidateModels : []);
    const merged = [REM.baseModelId || REM.model || 'FUT089'].concat(qCands, srcCands);
    merged.forEach(c => {
      const u = String(c || '').trim().toUpperCase();
      if (u && !SPI_EXCL.has(u) && !seen.has(u)) { seen.add(u); out.push(u); }
    });
    return out;
  }
  const isTryOut = Boolean(REM.isVirtualTryOut || (REM.facia && REM.facia.isVirtualTryOut) || new URLSearchParams(window.location.search).get('tryout') === '1');
  const candidateModels = buildCandidateList();
  let activeModelId = candidateModels[0] || String(REM.baseModelId || REM.model || 'FUT089').toUpperCase();
  let baseMod = resolveMod(activeModelId);
  let isSt = Boolean(REM.facia && REM.facia.enabled !== false && Cat && (Cat.isStencilEditable ? Cat.isStencilEditable(baseMod) : (!Cat.isStencilCapable || Cat.isStencilCapable(baseMod))));
  function adaptFaciaForModel(srcFacia, targetMod) {
    if (!srcFacia) return null;
    try {
      const f = JSON.parse(JSON.stringify(srcFacia));
      const maxZ = Math.max(1, Math.min(8, Number((targetMod && targetMod.zones) || 4)));
      if (f.pads && typeof f.pads === 'object') {
        const nextPads = {};
        Object.keys(f.pads).forEach(k => {
          const m = /^zone_(\d+)$/.exec(k);
          if (m && Number(m[1]) > maxZ) return;
          nextPads[k] = f.pads[k];
        });
        f.pads = nextPads;
      }
      return f;
    } catch (_) { return srcFacia; }
  }
  function syncMetaAndOrderCta() {
    if (sub) sub.textContent = activeModelId + ' · ' + (REM.hexId || '');
    const ord = document.getElementById('twinOrderCta');
    if (ord) {
      const show = candidateModels.length > 1 || isTryOut;
      ord.classList.toggle('is-open', show);
      if (show) {
        ord.textContent = isSt
          ? twT('🛒 Love ' + activeModelId + '? Order Panel & Glow Stencil →', '🛒 喜欢 ' + activeModelId + '？定制面板与夜光贴膜 →')
          : twT('🛒 Love ' + activeModelId + '? Order Official MiBoxer ' + activeModelId + ' →', '🛒 喜欢 ' + activeModelId + '？选购原装 MiBoxer ' + activeModelId + ' →');
        const href = 'http://' + location.hostname + ':8581/?openOrderModel=' + encodeURIComponent(activeModelId) + '&remote=' + encodeURIComponent(REM.id || '');
        ord.setAttribute('href', href);
        ord.onclick = (ev) => {
          if (window.opener && typeof window.opener.postMessage === 'function') {
            try {
              window.opener.postMessage({ type: 'MLRS_OPEN_ORDER_STEP4', model: activeModelId, remoteId: REM.id || '' }, '*');
              ev.preventDefault();
              window.opener.focus();
            } catch (_) {}
          }
        };
      }
    }
  }
  function renderCandidateBar() {
    const cb = document.getElementById('twinCandidateBar');
    if (!cb) return;
    if (candidateModels.length <= 1) { cb.classList.remove('is-open'); cb.innerHTML = ''; return; }
    cb.classList.add('is-open');
    cb.innerHTML = '<span class="cand-lbl">' + twT('⇄ Try Form Factor:', '⇄ 切换面板型号:') + '</span>' + candidateModels.map(mid =>
      '<button type="button" class="cand-btn' + (mid === activeModelId ? ' active' : '') + '" data-twin-cand="' + mid + '">' + mid + '</button>'
    ).join('');
    cb.querySelectorAll('[data-twin-cand]').forEach(btn => {
      btn.onclick = () => {
        const nextMid = btn.getAttribute('data-twin-cand');
        if (!nextMid || nextMid === activeModelId) return;
        activeModelId = nextMid;
        baseMod = resolveMod(activeModelId);
        isSt = Boolean(REM.facia && REM.facia.enabled !== false && Cat && (Cat.isStencilEditable ? Cat.isStencilEditable(baseMod) : (!Cat.isStencilCapable || Cat.isStencilCapable(baseMod))));
        if (!isSt) { night = false; peel = 0; }
        vsm = makeVsm(activeModelId);
        window.__twinVsm = vsm;
        activeZone = 1;
        syncMetaAndOrderCta();
        renderCandidateBar();
        renderToolbar();
        renderStage();
      };
    });
  }
  let night = false, peel = 0, activeZone = 1;
  const underEl = document.getElementById('underLayer');
  const overEl = document.getElementById('overLayer');
  const stBar = document.getElementById('statusBar');
  const tb = document.getElementById('twinToolbar');
  const cueEng = () => window.MiBoxerCueEngine || (Cat && Cat.MiBoxerCueEngine) || null;
  const hudHost = document.getElementById('twinActionHudHost');
  const actionHud = (hudHost && cueEng() && cueEng().createActionHud) ? cueEng().createActionHud(hudHost, { isZh: () => twLang === 'zh', dark: true, showProfileBtn: false }) : null;
  const twinSceneEngine = (Cat && typeof Cat.createSmartSceneToggleEngine === 'function') ? Cat.createSmartSceneToggleEngine({ scenes: Array.isArray(REM.smartScenes) ? REM.smartScenes : [] }) : null;
  window.__twinSceneEngine = twinSceneEngine;
  function getAllTwinPads() {
    return Object.assign({}, (REM.facia && REM.facia.pads) || {}, REM.surfaceBindings || {});
  }
  function getPadForKey(k) {
    if (!k) return null;
    if (REM.facia && REM.facia.pads && REM.facia.pads[k]) return REM.facia.pads[k];
    if (REM.surfaceBindings && REM.surfaceBindings[k]) return REM.surfaceBindings[k];
    return null;
  }
  function getTwinSharedMode() {
    return String((REM.facia && REM.facia.sharedSurfaceMode) || REM.sharedSurfaceMode || '').toLowerCase();
  }
  function resolveTwinSharedPad(slotKey) {
    const allP = getAllTwinPads();
    const sm = getTwinSharedMode();
    if (Cat && typeof Cat.resolveMultiZoneSharedPad === 'function') {
      return Cat.resolveMultiZoneSharedPad(activeModelId, { pads: allP, sharedSurfaceMode: sm }, activeZone, slotKey);
    }
    return allP[slotKey] || null;
  }
  function resolveTwinRotaryPad(gKey) {
    const allP = getAllTwinPads();
    const sm = getTwinSharedMode();
    if (Cat && typeof Cat.resolveZoneRotaryPad === 'function') return Cat.resolveZoneRotaryPad(allP, activeZone, gKey, { model: activeModelId, sharedSurfaceMode: sm });
    return allP[gKey] || null;
  }
  function isDeviceOrSceneKnobPadTw(p) {
    if (!p || typeof p !== 'object') return false;
    const tp = String(p.targetPreset || '');
    const asp = String(p.aspect || p.actionMode || '');
    if (tp === '__shift_3s__' || asp === 'shift_knob_3s' || (p.smartBind && p.smartBind.kind === 'knob_shift')) return false;
    return Boolean(tp.startsWith('dev:') || tp.startsWith('scene:') || tp.startsWith('scene_id:') || (p.smartBind && (p.smartBind.id || p.smartBind.entityId || p.smartBind.sceneId)));
  }
  function buildTwinK0sKnobBadge(zn) {
    if (!/^K0S(-B|-W)?$/i.test(String(activeModelId || ''))) return null;
    const allP = getAllTwinPads();
    const sm = getTwinSharedMode();
    const isScComTw = sm !== 'pinned_stencil' && Cat && typeof Cat.isZoneUsingScenesCommonKnob === 'function' && Cat.isZoneUsingScenesCommonKnob(allP, zn, sm);
    const kp = (Cat && typeof Cat.resolveZoneRotaryPad === 'function') ? Cat.resolveZoneRotaryPad(allP, zn, 'rotary_turn_free', { model: activeModelId, sharedSurfaceMode: sm }) : allP['rotary_turn_free'];
    const hdr = sm === 'pinned_stencil' ? 'PINNED KNOB' : (isScComTw ? 'SCENES KNOB' : ('Z' + zn + ' KNOB'));
    if (!kp || (!kp.targetPreset && !kp.label)) return { zone: zn, header: hdr, text: twLang === 'zh' ? '未绑定' : 'Unassigned' };
    const em = (kp.smartBind && kp.smartBind.emoji) ? (kp.smartBind.emoji + ' ') : '';
    const nm = String((kp.smartBind && kp.smartBind.deviceName) || kp.label || '').slice(0, 8);
    const u = /^(position|position_inv|blind|tilt|brightness|fan|volume)$/i.test(String(kp.aspect || '')) ? ' %' : (String(kp.aspect || '') === 'kelvin' ? ' K' : '');
    return { zone: zn, header: hdr, text: em + nm + u };
  }
  function toggleTwinDeviceKnobPad(pCfg, prefixLbl, z) {
    if (!pCfg) return false;
    const tp = String(pCfg.targetPreset || '');
    const sb = pCfg.smartBind && typeof pCfg.smartBind === 'object' ? pCfg.smartBind : null;
    const targetId = (sb && (sb.entityId || sb.id || sb.targetKey)) || (tp.startsWith('dev:') ? tp.slice(4) : '');
    if (!targetId) return false;
    const tHint = (sb && sb.targetHint) || pCfg.targetHint || '';
    const curSt = (twinSceneEngine && typeof twinSceneEngine.getDeviceState === 'function') ? twinSceneEngine.getDeviceState(targetId, tHint || undefined) : null;
    const nextOn = !(curSt && curSt.on === true);
    if (twinSceneEngine && typeof twinSceneEngine.setDeviceState === 'function') {
      twinSceneEngine.setDeviceState(targetId, { on: nextOn }, tHint || undefined);
    }
    const ce = cueEng(); if (ce && ce.play) ce.play(nextOn ? 'button_tap_on' : 'button_tap_off', { userGesture: true });
    const em = (sb && sb.emoji) ? (sb.emoji + ' ') : '';
    const nm = (sb && sb.deviceName) || pCfg.label || targetId;
    const hTxt = prefixLbl + em + nm + ' · ' + (nextOn ? 'ON' : 'OFF');
    if (stBar) stBar.textContent = '● ' + hTxt;
    if (actionHud) actionHud.show(hTxt);
    const effHexR = REM.relayTargetHex || REM.hexId || '';
    postToTwin3d({ type: 'TWIN_VIRTUAL_ACT', modelId: activeModelId, hexId: effHexR, zone: z, action: nextOn ? 'on' : 'off', targetId: targetId, targetHint: tHint, value: nextOn ? 100 : 0, label: nm, reqId: 'twk_' + Date.now() });
    fetch('/api/virtual_send', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Twin-Token': TOK },
      body: JSON.stringify({ hex: effHexR, zone: z, action: nextOn ? 'on' : 'off', targetId: targetId, targetHint: tHint, value: nextOn ? 100 : 0 })
    }).catch(() => {});
    return true;
  }
  function isScenePad(p) {
    if (!p || typeof p !== 'object') return false;
    return Boolean((p.smartBind && p.smartBind.kind === 'scene') || String(p.targetPreset || '').startsWith('scene:'));
  }
  function buildTwinK0sBadges() {
    if (!/^K0S(-B|-W)?$/i.test(String(activeModelId || ''))) return null;
    const out = {};
    [1, 2, 3, 4].forEach(zn => {
      const p = getPadForKey('zone_' + zn);
      if (!p || !p.targetPreset) return;
      if (isScenePad(p)) {
        const sid = (p.smartBind && p.smartBind.sceneId) || String(p.targetPreset || '').slice(6);
        const isOn = Boolean(twinSceneEngine && twinSceneEngine.isActive(sid));
        const seen = Boolean(twinSceneEngine && twinSceneEngine.getSnapshot(sid));
        out[zn] = { emoji: (p.smartBind && p.smartBind.emoji) || '✨', name: String(p.label || (p.smartBind && p.smartBind.deviceName) || ('Zone ' + zn)).slice(0, 11), state: isOn ? '● ON · Tap=Off' : (seen ? '○ OFF · Tap=On' : '○ READY'), active: isOn };
      } else {
        out[zn] = { name: String(p.label || ('Zone ' + zn)).slice(0, 11), state: String(p.aspect || 'READY').toUpperCase().slice(0, 10) };
      }
    });
    return out;
  }
  function triggerTwinScenePad(pCfg, z, labelPrefix) {
    if (!twinSceneEngine) return false;
    const res = twinSceneEngine.trigger(pCfg, { isZh: twLang === 'zh', prefix: labelPrefix || '', zone: z, userGesture: true });
    if (stBar && res.hudText) stBar.textContent = res.hudText;
    if (actionHud && res.hudText) actionHud.show(res.hudText);
    const effHex = REM.relayTargetHex || REM.hexId || '';
    const mappedActs = (res.actions || []).map(a => Object.assign({}, a, { id: (a && (a.targetHint || a.id)) || '' }));
    postToTwin3d({ type: 'TWIN_EXEC_SCENE', sceneId: res.sceneId, state: res.phase, offMode: res.offMode, actions: mappedActs, reqId: 'tws_' + Date.now() });
    fetch('/api/virtual_send', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Twin-Token': TOK },
      body: JSON.stringify({ hex: effHex, zone: z, action: 'smart_scene', sceneId: res.sceneId, state: res.phase, offMode: res.offMode, actions: res.actions })
    }).catch(() => {});
    return true;
  }
  let want3d = false;
  let pushTurnClutchOn = false;
  let twinClutchKelvin = 3200;
  let twin3dLoaded = false;
  function inferTwinFocusRoom() {
    if (REM.conciergeScope && REM.conciergeScope.roomKey && REM.conciergeScope.roomKey !== 'all') return REM.conciergeScope.roomKey;
    const allP = getAllTwinPads();
    const hints = Object.values(allP).map(p => String((p && (p.targetHint || (p.smartBind && p.smartBind.targetHint))) || '')).join(' ');
    if (/garage|gate|fountain|patio|driveway/.test(hints)) return 'patio';
    if (/kitchen|espresso/.test(hints)) return 'kitchen';
    if (/bed|suite|master/.test(hints)) return 'suite';
    if (/lounge|sofa|cove/.test(hints)) return 'lounge';
    return 'whole';
  }
  function inferTwinDeviceHints() {
    const out = [];
    if (REM.conciergeScope && Array.isArray(REM.conciergeScope.targetHints)) {
      REM.conciergeScope.targetHints.forEach(h => { if (h && out.indexOf(h) < 0) out.push(h); });
    }
    const allP = getAllTwinPads();
    Object.values(allP).forEach(p => {
      const h = p && (p.targetHint || (p.smartBind && p.smartBind.targetHint));
      if (h && out.indexOf(h) < 0) out.push(h);
    });
    return out;
  }
  function postToTwin3d(msg) {
    const fr = document.getElementById('twin3dIframe');
    if (fr && fr.contentWindow && want3d) {
      try { fr.contentWindow.postMessage(msg, '*'); } catch (_) {}
    }
  }
  function sync3dStageLayout() {
    const gate = document.getElementById('twinRotateGate');
    const fr = document.getElementById('twin3dIframe');
    const gTtl = document.getElementById('twinGateTitle');
    const gSub = document.getElementById('twinGateSub');
    const gBack = document.getElementById('twinGateBackBtn');
    const exBtn = document.getElementById('twin3dExitBtn');
    if (gTtl) gTtl.textContent = twT('Rotate phone to Landscape for 3D View', '请将手机横屏以开启 3D 实景');
    if (gSub) gSub.textContent = twT('3D Smart Home opens in a 62% 3D + 38% Remote split stage for effortless thumb control.', '横屏自动进入 62% 3D 实景 + 38% 虚拟遥控并排操控模式。');
    if (gBack) gBack.textContent = twT('← Back to Portrait Remote', '← 返回竖屏遥控');
    if (exBtn) exBtn.textContent = twT('✕ Exit 3D', '✕ 退出 3D');
    const w = window.innerWidth || 393, h = window.innerHeight || 852;
    const isMobPortrait = w < 768 && h > w;
    if (!want3d) {
      document.body.classList.remove('is-3d-split');
      if (gate) gate.classList.remove('is-open');
    } else if (isMobPortrait) {
      document.body.classList.remove('is-3d-split');
      if (gate) gate.classList.add('is-open');
    } else {
      if (gate) gate.classList.remove('is-open');
      document.body.classList.add('is-3d-split');
      if (fr && !twin3dLoaded) {
        twin3dLoaded = true;
        fr.onload = () => {
          const rm = inferTwinFocusRoom();
          const devIds = inferTwinDeviceHints();
          setTimeout(() => {
            postToTwin3d({ type: 'TWIN_SET_REMOTE_FOCUS', active: rm !== 'whole', room: rm === 'whole' ? 'all' : rm, deviceIds: devIds });
            postToTwin3d({ type: 'TWIN_RESIZE' });
          }, 260);
        };
        fr.src = '/?embed=1&labels=pins&lang=' + (twLang === 'zh' ? 'zh-CN' : 'en');
      } else {
        setTimeout(() => postToTwin3d({ type: 'TWIN_RESIZE' }), 80);
      }
    }
    requestAnimationFrame(() => { if (typeof fitTwinSvgToViewport === 'function') fitTwinSvgToViewport(); });
  }
  function renderRotClutchBar() {
    const bar = document.getElementById('twinRotClutchBar');
    if (!bar) return;
    const isRot = /K0|K1|K2|K3|K5|K6|FUT087/i.test(String(activeModelId || ''));
    if (!isRot) { bar.classList.remove('is-open'); bar.innerHTML = ''; return; }
    bar.classList.add('is-open');
    bar.innerHTML = '<button type="button" class="rot-clutch-btn" id="twinPushTurnClutchBtn" data-push-turn-clutch="1" aria-pressed="' + (pushTurnClutchOn ? 'true' : 'false') + '">' +
      twT('⬇↻ Push-Turn', '⬇↻ 按压旋转') + (pushTurnClutchOn ? ' ON' : '') + '</button>';
    const cb = bar.querySelector('#twinPushTurnClutchBtn');
    if (cb) {
      cb.onclick = () => {
        pushTurnClutchOn = !pushTurnClutchOn;
        cb.setAttribute('aria-pressed', pushTurnClutchOn ? 'true' : 'false');
        cb.textContent = twT('⬇↻ Push-Turn', '⬇↻ 按压旋转') + (pushTurnClutchOn ? ' ON' : '');
        const ce = cueEng();
        if (ce && ce.play) ce.play(pushTurnClutchOn ? 'dial_push_engage' : 'dial_push_release', { userGesture: true });
        if (actionHud) actionHud.show(pushTurnClutchOn ? twT('⬇↻ Push-Turn ON · Twist controls secondary', '⬇↻ 按压旋转已开启 · 旋转控副档') : twT('○↻ Free Turn · Twist controls primary', '○↻ 轻转模式 · 旋转控主档'));
      };
    }
  }
  const _gBackEl = document.getElementById('twinGateBackBtn');
  if (_gBackEl) _gBackEl.onclick = () => { want3d = false; sync3dStageLayout(); renderToolbar(); };
  const _exBtnEl = document.getElementById('twin3dExitBtn');
  if (_exBtnEl) _exBtnEl.onclick = () => { want3d = false; sync3dStageLayout(); renderToolbar(); };
  let prevTempModeOn = false;
  const vsmBadge = document.createElement('div');
  vsmBadge.style.cssText = 'display:flex;gap:6px;justify-content:center;align-items:center;margin:4px 0;flex-wrap:wrap;';
  vsmBadge.innerHTML = '<span data-vsm-mode-pill="1" style="display:none;font-size:10.5px;font-weight:700;padding:2px 8px;border-radius:999px;background:rgba(37,99,235,.22);color:#e0f2fe;border:1px solid rgba(96,165,250,.45)"></span><span data-vsm-timer="1" style="display:none;font-size:10.5px;font-weight:700;padding:2px 8px;border-radius:999px;background:rgba(14,116,144,.28);color:#bae6fd;border:1px solid rgba(125,211,252,.5)"></span>';
  if (stBar && stBar.parentElement) stBar.parentElement.insertBefore(vsmBadge, stBar);
  function sendAct(act, val, z) {
    const effHex = REM.relayTargetHex || REM.hexId || '';
    const effDevId = parseInt(String(effHex || '').replace(/^0x/i, ''), 16) || Number(REM.device_id || 0);
    postToTwin3d({ type: 'TWIN_VIRTUAL_ACT', modelId: activeModelId, hexId: effHex, zone: z, action: act, value: val, reqId: 'twa_' + Date.now() });
    stBar.textContent = 'TX [' + (REM.hexId || REM.id) + (REM.relayTargetHex ? ('→' + REM.relayTargetHex) : '') + ' Z' + z + '] → ' + act;
    fetch('/api/virtual_send', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Twin-Token': TOK },
      body: JSON.stringify({ hex: effHex, device_id: effDevId, remote_type: REM.remote_type || 'fut089', group_id: z, zone: z, action: act, value: val })
    }).then(() => { stBar.textContent = '✓ Sent ' + act + ' (Z' + z + ')'; }).catch(() => {});
  }
  function makeVsm(mid) {
    return (Cat && Cat.createVirtualRemoteStateMachine) ? Cat.createVirtualRemoteStateMachine(mid, {
      onEmit: (r) => sendAct(r.action, r.value, (r.groupId !== undefined && r.groupId !== null) ? r.groupId : activeZone),
      onStateChange: (st) => {
        const pill = vsmBadge.querySelector('[data-vsm-mode-pill="1"]');
        if (pill && st) {
          const showPill = /S[12]|FUT006|C3|C4|C12|K3|K5|K6|U3/i.test(mid);
          pill.style.display = showPill ? 'inline-flex' : 'none';
          if (showPill) pill.textContent = (mid + ' · ' + (st.ledText || st.ringMode.toUpperCase()));
        }
        const tm = vsmBadge.querySelector('[data-vsm-timer="1"]');
        if (tm && st) {
          tm.style.display = st.countdownSec > 0 ? 'inline-flex' : 'none';
          if (st.countdownSec > 0) tm.textContent = '60S OFF: ' + st.countdownSec + 's';
        }
        if (actionHud && st) {
          if (st.tempMode) {
            prevTempModeOn = true;
            const rem = Math.max(400, (st.tempMode.expiresAt || (Date.now() + 3000)) - Date.now());
            actionHud.startCountdown(rem, twLang === 'zh' ? st.tempMode.labelZh : st.tempMode.label, twLang === 'zh' ? st.tempMode.revertLabelZh : st.tempMode.revertLabel);
          } else if (prevTempModeOn) {
            prevTempModeOn = false;
            actionHud.clearCountdown(twT('↩ Default Brightness Mode', '↩ 默认亮度模式'));
          }
        }
      }
    }) : null;
  }
  let vsm = makeVsm(activeModelId);
  let rotCtrl = null;
  window.__twinVsm = vsm;
  window.__twinRotary = null;
  function renderStage() {
    if (rotCtrl && typeof rotCtrl.destroy === 'function') { try { rotCtrl.destroy(); } catch (_) {} rotCtrl = null; window.__twinRotary = null; }
    document.body.classList.toggle('night', night);
    if (!Cat || !Cat.renderModelSvg) { overEl.innerHTML = '<div>Catalog unavailable</div>'; return; }
    if (isSt && peel > 0) {
      underEl.style.display = 'flex';
      underEl.innerHTML = Cat.renderModelSvg(baseMod.id, { uid: 'tw_bare_' + activeModelId, activeZone, size: 'large' });
      overEl.style.clipPath = 'inset(0 ' + peel + '% 0 0)';
    } else {
      underEl.style.display = 'none';
      overEl.style.clipPath = 'none';
    }
    const isK0sTw = /^K0S(-B|-W)?$/i.test(String(baseMod.id || ''));
    const effFacia = (isSt && !isK0sTw) ? adaptFaciaForModel(REM.facia, baseMod) : null;
    overEl.innerHTML = Cat.renderModelSvg(baseMod.id, {
      uid: 'tw_over_' + activeModelId, activeZone, size: 'large',
      facia: effFacia,
      quadrantBadges: isK0sTw ? (buildTwinK0sBadges() || undefined) : undefined,
      knobBadge: isK0sTw ? (buildTwinK0sKnobBadge(activeZone) || undefined) : undefined,
      touchZones: (isSt && !isK0sTw) ? (REM.touchZones || REM.touch_zones) : null,
      luminousPreview: isSt && !isK0sTw && night
    });
    const overSvg = overEl.querySelector('svg');
    if (vsm) vsm.setSvgEl(overSvg);
    if (overSvg && Cat && typeof Cat.attachCircularRotaryTwist === 'function' && /K0|K1|K2|K3|K5|K6|FUT087/i.test(String(activeModelId || ''))) {
      rotCtrl = Cat.attachCircularRotaryTwist(overSvg, {
        modelId: activeModelId,
        vsm,
        actionHud,
        onStep: (dir, deg) => {
          const ce = cueEng(); if (ce) ce.unlock();
          const stPre = (vsm && vsm.getState) ? vsm.getState() : null;
          const rotKeyTw = (pushTurnClutchOn || (stPre && stPre.tempMode)) ? 'rotary_turn_pushed' : 'rotary_turn_free';
          const rotPad = resolveTwinRotaryPad(rotKeyTw);
          if (rotPad && !isScenePad(rotPad) && Cat && typeof Cat.stepContinuousRotaryBinding === 'function') {
            const isPinTwR = getTwinSharedMode() === 'pinned_stencil';
            const isScComTwR = Boolean(rotPad._scenesCommonKnob);
            const gLbl = isPinTwR
              ? (rotKeyTw === 'rotary_turn_pushed' ? '🏷️ Shift' : '🏷️ Knob')
              : (isScComTwR
                  ? (rotKeyTw === 'rotary_turn_pushed' ? (twLang === 'zh' ? '🎬 场景切档' : '🎬 Scenes Shift') : (twLang === 'zh' ? '🎬 场景共用旋钮' : '🎬 Scenes Knob'))
                  : (isK0sTw
                      ? (rotKeyTw === 'rotary_turn_pushed' ? ('Z' + activeZone + ' Shift') : ('Z' + activeZone + ' Knob'))
                      : ((stPre && stPre.tempMode) ? (twLang === 'zh' ? '⬇↻ 按下旋转' : '⬇↻ Push & Turn') : (twLang === 'zh' ? '○↻ 轻转调节' : '○↻ No-Push Turn'))));
            const cRes = Cat.stepContinuousRotaryBinding(rotPad, dir, { stateStore: twinSceneEngine, isZh: twLang === 'zh', gestureLabel: gLbl, userGesture: true });
            if (cRes && cRes.handled) {
              if (stBar) stBar.textContent = '● ' + cRes.hudText;
              if (actionHud) actionHud.show(cRes.hudText);
              const effHexR = REM.relayTargetHex || REM.hexId || '';
              const effDevIdR = parseInt(String(effHexR || '').replace(/^0x/i, ''), 16) || Number(REM.device_id || 0);
              postToTwin3d({ type: 'TWIN_VIRTUAL_ACT', modelId: activeModelId, hexId: effHexR, zone: activeZone, action: cRes.dispatchAction, targetHint: cRes.targetHint || '', value: cRes.value, label: gLbl, reqId: 'twr_' + Date.now() });
              fetch('/api/virtual_send', {
                method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Twin-Token': TOK },
                body: JSON.stringify({ hex: effHexR, device_id: effDevIdR, group_id: activeZone, zone: activeZone, acceptGroups: rotPad.acceptGroups || null, action: cRes.dispatchAction, targetId: cRes.targetId, targetHint: cRes.targetHint || '', kind: cRes.kind, aspect: cRes.aspect, value: cRes.value })
              }).catch(() => {});
              return;
            }
          }
          if (pushTurnClutchOn && !(stPre && stPre.tempMode)) {
            const pk = twinClutchKelvin;
            twinClutchKelvin = Math.max(2700, Math.min(6500, twinClutchKelvin + (dir > 0 ? 300 : -300)));
            const kPct = Math.round(((twinClutchKelvin - 2700) / 3800) * 100);
            const ceK = cueEng();
            if (ceK && ceK.play) {
              ceK.play(dir > 0 ? 'dial_push_cw' : 'dial_push_ccw', { direction: dir > 0 ? 'cw' : 'ccw', valuePct: kPct });
              if (twinClutchKelvin === pk || twinClutchKelvin === 2700 || twinClutchKelvin === 6500) ceK.play('slider_rail_limit');
            }
            const lblC = '⬇↻ ' + activeModelId + ' · CCT ' + twinClutchKelvin + 'K';
            if (stBar) stBar.textContent = '● ' + lblC;
            if (actionHud) actionHud.show(lblC);
            sendAct('kelvin', kPct, activeZone);
            return;
          }
          if (!vsm) return;
          const res = vsm.press('rotary_step', dir, activeZone, { dialAngleDeg: deg });
          const stNow = vsm.getState ? vsm.getState() : null;
          if (stNow && Number.isFinite(Number(stNow.kelvin))) twinClutchKelvin = Number(stNow.kelvin);
          const lbl = (res && res.ledText)
            ? (activeModelId + ' · ' + res.ledText)
            : (res && res.action === 'kelvin' ? ('🎡 CCT ' + (res.kelvin || (2700 + Math.round((res.value || 0) * 38))) + 'K') : ('○↻ Brightness ' + (res && res.value !== undefined ? res.value : 0) + '%'));
          if (stBar) stBar.textContent = (res && res.emitRf ? '● ' : '◉ ') + lbl;
          if (actionHud && !(stNow && stNow.tempMode)) actionHud.show(lbl);
          if (res && res.emitRf) sendAct(res.action, res.value, res.groupId !== undefined ? res.groupId : activeZone);
        }
      });
      window.__twinRotary = rotCtrl;
    }
    overEl.querySelectorAll('[data-zone]').forEach(el => {
      el.style.cursor = 'pointer';
      el.onclick = () => {
        if (overSvg && overSvg.getAttribute('data-rotary-suppress-click') === '1') return;
        const ce = cueEng(); if (ce) ce.unlock();
        activeZone = Number(el.getAttribute('data-zone')) || 1;
        const zPad = getPadForKey('zone_' + activeZone);
        if (isScenePad(zPad) && triggerTwinScenePad(zPad, activeZone, 'Zone ' + activeZone + ' · ')) {
          renderStage();
          return;
        }
        if (vsm) vsm.press('zone_' + activeZone, activeZone, activeZone);
        if (actionHud) actionHud.show('🔘 Zone ' + activeZone + ' Armed · ' + activeModelId);
        renderStage();
      };
    });
    let lastTapMs = 0, lastTapAct = '';
    overEl.querySelectorAll('[data-act],[data-action],[data-pad-key]').forEach(el => {
      if (el.hasAttribute('data-zone')) return;
      el.style.cursor = 'pointer';
      const elAct = String(el.getAttribute('data-act') || el.getAttribute('data-action') || '');
      const elTag = String(el.tagName || '').toLowerCase();
      const elPk = String(el.getAttribute('data-pad-key') || elAct);
      const isDiscRgbTw = (elAct === 'hue' && (el.getAttribute('data-val') === '0' || el.getAttribute('data-val') === '120' || el.getAttribute('data-val') === '240') && elTag === 'rect');
      const isDiscPushTw = isDiscRgbTw || /_mode_rotate$/i.test(elPk) || /^(btn_|center_|zone_|stk_)/i.test(elPk) || elTag === 'text' || elTag === 'polygon' || el.hasAttribute('data-rotary-ring');
      const isContTw = /^(brightness|kelvin|saturation|hue)$/i.test(elAct) && !isDiscPushTw;
      if (isContTw && overSvg) {
        let draggingTw = false, lastTxTw = 0, lastCueTw = -999, lastPtrScrubMs = 0;
        const clientToSvgTw = (cx, cy) => {
          try {
            const pt = overSvg.createSVGPoint();
            pt.x = cx; pt.y = cy;
            const ctm = overSvg.getScreenCTM();
            if (ctm) return pt.matrixTransform(ctm.inverse());
          } catch (_) {}
          return { x: 0, y: 0 };
        };
        const scrubTw = (ev, forceTx) => {
          const ce = cueEng(); if (ce) ce.unlock();
          const bb = el.getBBox();
          const sp = clientToSvgTw(ev.clientX, ev.clientY);
          let outVal = 50;
          if (elAct === 'hue' && (elTag === 'circle' || bb.height > bb.width * 0.75)) {
            const cx = elTag === 'circle' && el.hasAttribute('cx') ? parseFloat(el.getAttribute('cx')) : (bb.x + bb.width / 2);
            const cy = elTag === 'circle' && el.hasAttribute('cy') ? parseFloat(el.getAttribute('cy')) : (bb.y + bb.height / 2);
            outVal = Math.round(((Math.atan2(sp.y - cy, sp.x - cx) * 180) / Math.PI + 90 + 360) % 360) % 360;
          } else if (bb.width > 0 && bb.height > 0) {
            const vert = bb.height > bb.width * 1.3;
            const frac = Math.max(0, Math.min(1, vert ? (1 - (sp.y - bb.y) / bb.height) : ((sp.x - bb.x) / bb.width)));
            outVal = Math.round(frac * 100);
          }
          if (ce) {
            if (elAct === 'hue' && Math.abs(outVal - lastCueTw) >= 15) { ce.play('wheel_hue_tick', { hueDeg: outVal }); lastCueTw = outVal; }
            else if (elAct !== 'hue' && Math.abs(outVal - lastCueTw) >= 5) { ce.play((outVal <= 0 || outVal >= 100) ? 'slider_rail_limit' : 'slider_scrub_tick', { valuePct: outVal }); lastCueTw = outVal; }
          }
          const nowT = Date.now();
          if (!forceTx && nowT - lastTxTw < 135) return;
          lastTxTw = nowT;
          const sharedPadTw = resolveTwinSharedPad(elAct);
          if (sharedPadTw && isDeviceOrSceneKnobPadTw(sharedPadTw) && !isScenePad(sharedPadTw) && Cat && typeof Cat.applyContinuousSurfaceValue === 'function') {
            const smTw = getTwinSharedMode();
            const cRes = Cat.applyContinuousSurfaceValue(sharedPadTw, outVal, {
              stateStore: twinSceneEngine,
              isZh: twLang === 'zh',
              sourceSlot: elAct,
              gestureLabel: smTw === 'pinned_stencil' ? '🏷️ Stencil' : ('Z' + activeZone),
              skipCue: true
            });
            if (cRes && cRes.handled) {
              if (stBar) stBar.textContent = '● ' + cRes.hudText;
              if (actionHud) actionHud.show(cRes.hudText);
              const effHexC = REM.relayTargetHex || REM.hexId || '';
              const effDevIdC = parseInt(String(effHexC || '').replace(/^0x/i, ''), 16) || Number(REM.device_id || 0);
              fetch('/api/virtual_send', {
                method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Twin-Token': TOK },
                body: JSON.stringify({ hex: effHexC, device_id: effDevIdC, group_id: activeZone, zone: activeZone, acceptGroups: sharedPadTw.acceptGroups || null, targetId: cRes.targetId, targetHint: cRes.targetHint || '', kind: cRes.kind, aspect: cRes.aspect, action: cRes.dispatchAction, value: cRes.value })
              }).catch(() => {});
              return;
            }
          }
          if (actionHud) actionHud.show('🎚️ ' + elAct + ' ' + outVal + (elAct === 'hue' ? '°' : '%'));
          sendAct(elAct, outVal, activeZone);
        };
        const onMoveTw = (ev) => { if (draggingTw) scrubTw(ev, false); };
        const onUpTw = (ev) => {
          if (!draggingTw) return;
          draggingTw = false;
          lastPtrScrubMs = Date.now();
          window.removeEventListener('pointermove', onMoveTw, true);
          window.removeEventListener('pointerup', onUpTw, true);
          window.removeEventListener('pointercancel', onUpTw, true);
          scrubTw(ev, true);
        };
        el.style.touchAction = 'none';
        el.onpointerdown = (ev) => {
          ev.preventDefault(); ev.stopPropagation();
          draggingTw = true;
          lastPtrScrubMs = Date.now();
          window.addEventListener('pointermove', onMoveTw, true);
          window.addEventListener('pointerup', onUpTw, true);
          window.addEventListener('pointercancel', onUpTw, true);
          scrubTw(ev, true);
        };
        el.onclick = (ev) => { if (Date.now() - lastPtrScrubMs < 400) return; scrubTw(ev, true); };
        return;
      }
      let ht = null, ct = null, held = false, clearWinBound = false;
      const clearH = () => {
        if (ct) { clearTimeout(ct); ct = null; }
        if (ht) { clearTimeout(ht); ht = null; }
        if (clearWinBound) {
          clearWinBound = false;
          window.removeEventListener('pointerup', clearH, true);
          window.removeEventListener('pointercancel', clearH, true);
        }
      };
      el.onpointerdown = (ev) => {
        clearH();
        const ce = cueEng(); if (ce) ce.unlock();
        pulseFeedback(ev);
        held = false;
        if (!clearWinBound) {
          clearWinBound = true;
          window.addEventListener('pointerup', clearH, true);
          window.addEventListener('pointercancel', clearH, true);
        }
        ct = setTimeout(() => { if (overSvg && overSvg.getAttribute('data-rotary-twisting') === '1') return; if (ce) ce.play('button_hold_charge'); }, 160);
        ht = setTimeout(() => {
          clearH();
          if (overSvg && (overSvg.getAttribute('data-rotary-twisting') === '1' || overSvg.getAttribute('data-rotary-suppress-click') === '1')) return;
          held = true;
          const act = el.getAttribute('data-pad-key') || el.getAttribute('data-action') || el.getAttribute('data-act') || 'on';
          if (isK0sTw && (act === 'knob_center' || act === 'rotary_hold')) {
            const hPad = resolveTwinRotaryPad('rotary_hold');
            const hPfx = getTwinSharedMode() === 'pinned_stencil' ? '🏷️ Knob Hold · ' : (hPad && hPad._scenesCommonKnob ? '🎬 Scenes Knob Hold · ' : ('Z' + activeZone + ' Knob Hold · '));
            if (isDeviceOrSceneKnobPadTw(hPad)) {
              if (isScenePad(hPad) && triggerTwinScenePad(hPad, activeZone, hPfx)) { renderStage(); return; }
              if (toggleTwinDeviceKnobPad(hPad, hPfx, activeZone)) return;
            }
          }
          if (ce) ce.play('button_hold_latch');
          if (vsm) {
            const r = vsm.press(act, el.getAttribute('data-val'), activeZone, { hold: true, suppressCue: true });
            if (r && !r.emitRf) stBar.textContent = '◉ Local: ' + (r.reason || r.ringMode || '0 RF');
          } else sendAct(act + '_hold', undefined, activeZone);
          if (actionHud && !(vsm && vsm.getState && vsm.getState().tempMode)) actionHud.show('⏱️ Hold Latched · ' + act);
        }, 600);
      };
      el.onpointerup = clearH; el.onpointercancel = clearH; el.onpointerleave = clearH;
      el.onclick = () => {
        if (overSvg && overSvg.getAttribute('data-rotary-suppress-click') === '1') return;
        if (held) { held = false; return; }
        const ce = cueEng();
        const act = el.getAttribute('data-pad-key') || el.getAttribute('data-action') || el.getAttribute('data-act') || 'on';
        const val = el.getAttribute('data-val');
        if (isK0sTw && (act === 'knob_center' || act === 'rotary_push_1x')) {
          const pPad = resolveTwinRotaryPad('rotary_push_1x');
          const pPfx = getTwinSharedMode() === 'pinned_stencil' ? '🏷️ Knob Push · ' : (pPad && pPad._scenesCommonKnob ? '🎬 Scenes Knob Push · ' : ('Z' + activeZone + ' Knob Push · '));
          if (isDeviceOrSceneKnobPadTw(pPad)) {
            if (isScenePad(pPad) && triggerTwinScenePad(pPad, activeZone, pPfx)) { renderStage(); return; }
            if (toggleTwinDeviceKnobPad(pPad, pPfx, activeZone)) return;
          }
        }
        if (/^(mode|btn_m|mode_pad|set_white|btn_w|white_pad|center_w|mode_speed_up|speed_up|btn_sup|mode_speed_down|speed_dn|btn_sdn|(?:hue|bri|cct|sat)_seg_\d+|(?:left|right)_bar(?:_\d+)?)$/i.test(act)) {
          const shDisc = resolveTwinSharedPad(act);
          if (shDisc && isDeviceOrSceneKnobPadTw(shDisc)) {
            const sPfx = (getTwinSharedMode() === 'pinned_stencil' ? '🏷️ ' : '') + (shDisc.label || act) + ' · ';
            if (isScenePad(shDisc) && triggerTwinScenePad(shDisc, activeZone, sPfx)) { renderStage(); return; }
            if (toggleTwinDeviceKnobPad(shDisc, sPfx, activeZone)) return;
          }
        }
        const pCfg = getPadForKey(act);
        if (isScenePad(pCfg) && triggerTwinScenePad(pCfg, activeZone, '')) {
          renderStage();
          return;
        }
        const nowT = Date.now();
        const isDbl = (act === lastTapAct && (nowT - lastTapMs) < 360);
        lastTapMs = nowT; lastTapAct = act;
        if (isDbl && ce) ce.play('button_double_push');
        else if (ce && /^(brightness|kelvin|saturation|color_temp|level)$/i.test(act)) ce.play('slider_scrub_tick', { valuePct: val !== null ? Number(val) : 50 });
        else if (ce && /^hue$/i.test(act)) ce.play('wheel_hue_tick', { hueDeg: val !== null ? Number(val) : 180 });
        if (vsm) {
          const r = vsm.press(act, val !== null ? Number(val) : undefined, activeZone, { suppressCue: isDbl });
          if (r && !r.emitRf) stBar.textContent = '◉ Local: ' + (r.reason || r.ringMode || '0 RF');
          if (isK0sTw && (act === 'knob_center' || act === 'rotary_push_1x') && actionHud && vsm.getState && vsm.getState().tempMode) {
            const shPad = resolveTwinRotaryPad('rotary_turn_pushed');
            if (isDeviceOrSceneKnobPadTw(shPad)) {
              const shEm = (shPad.smartBind && shPad.smartBind.emoji) ? (shPad.smartBind.emoji + ' ') : '';
              const shNm = (shPad.smartBind && shPad.smartBind.deviceName) || shPad.label || 'Secondary';
              const shLbl = shPad._scenesCommonKnob ? twT('Scenes', '场景') : ('Z' + activeZone);
              actionHud.startCountdown(3000, twT('🎡 ' + shLbl + ' Shift Turn · ' + shEm + shNm, '🎡 ' + shLbl + ' 切档旋钮 · ' + shEm + shNm), twT('↩ Default ' + shLbl + ' Knob', '↩ 返回 ' + shLbl + ' 默认旋钮'));
            }
          }
        } else sendAct(act, val !== null ? Number(val) : undefined, activeZone);
        if (actionHud && !(vsm && vsm.getState && vsm.getState().tempMode)) {
          actionHud.show(isDbl ? ('👆👆 2× Push · ' + act) : ('👆 ' + act + (val !== null ? (' ' + val) : '')));
        }
      };
    });
  }
  function fitTwinSvgToViewport() {
    const stageEl = document.getElementById('twinStage');
    const overSvg = overEl.querySelector('svg');
    const underSvg = underEl.querySelector('svg');
    if (!stageEl || !overSvg) return;
    let vbX = 0, vbY = 0, vbW = 0, vbH = 0;
    if (overSvg.isConnected && (typeof overSvg.getClientRects !== 'function' || overSvg.getClientRects().length > 0)) {
      try {
        const bb = overSvg.getBBox();
        if (bb && bb.width > 10 && bb.height > 10) {
          const pad = 4;
          vbX = bb.x - pad; vbY = bb.y - pad;
          vbW = bb.width + pad * 2; vbH = bb.height + pad * 2;
        }
      } catch (_) {}
    }
    if (!vbW || !vbH) {
      const parts = String(overSvg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
      if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
        vbX = parts[0]; vbY = parts[1]; vbW = parts[2]; vbH = parts[3];
      } else {
        vbW = 106; vbH = 146;
      }
    }
    const vbStr = vbX + ' ' + vbY + ' ' + vbW + ' ' + vbH;
    const stageRect = stageEl.getBoundingClientRect();
    const isSplit = document.body.classList.contains('is-3d-split');
    const isTallHandheld = vbH > 1.7 * vbW;
    const isMobPortrait = !isSplit && window.innerWidth <= 640;
    let availW = Math.max(isSplit ? 120 : 240, (stageRect.width || window.innerWidth) - 8);
    let availH = Math.max(isSplit ? 120 : 300, (stageRect.height || (window.innerHeight - 96)) - 4);
    if (isMobPortrait && isTallHandheld) {
      availW = Math.min(availW, Math.floor(Math.min(window.innerWidth * 0.78, 230)));
      availH = Math.min(availH, Math.floor(Math.min(window.innerHeight * 0.58, 470)));
    }
    let scale = Math.min(availW / vbW, availH / vbH);
    if (window.innerWidth >= 768 && !isSplit) scale = Math.min(scale, 520 / vbW);
    const wPx = Math.floor(vbW * scale);
    const hPx = Math.floor(vbH * scale);
    [overSvg, underSvg].forEach(s => {
      if (!s) return;
      s.setAttribute('viewBox', vbStr);
      s.setAttribute('preserveAspectRatio', 'xMidYMid meet');
      s.removeAttribute('width');
      s.removeAttribute('height');
      s.style.setProperty('max-width', (isMobPortrait && isTallHandheld) ? 'min(78vw, 230px)' : 'none', 'important');
      s.style.setProperty('max-height', (isMobPortrait && isTallHandheld) ? 'min(58dvh, 470px)' : 'none', 'important');
      s.style.setProperty('width', wPx + 'px', 'important');
      s.style.setProperty('height', hPx + 'px', 'important');
    });
  }
  function renderToolbar() {
    const hdrActs = document.getElementById('hdrActs');
    if (hdrActs) {
      hdrActs.querySelectorAll('.tw-hdr-btn').forEach(x => x.remove());
      const b3d = document.createElement('button');
      b3d.type = 'button'; b3d.className = 'btn tw-hdr-btn' + (want3d ? ' active' : '');
      b3d.setAttribute('data-twin-3d-toggle', '1');
      b3d.textContent = twT('🏠 3D View', '🏠 3D 实景');
      b3d.onclick = () => { want3d = !want3d; sync3dStageLayout(); renderToolbar(); };
      hdrActs.appendChild(b3d);
      const ceB = cueEng();
      if (ceB) {
        const bc = document.createElement('button');
        bc.type = 'button'; bc.className = 'btn tw-hdr-btn';
        bc.setAttribute('data-cue-profile-btn', '1'); bc.setAttribute('data-cue-compact', '1');
        bc.textContent = ceB.getProfileMeta(undefined, twLang === 'zh').icon;
        bc.title = twT('Sound & Haptics', '触感音效与震动');
        bc.onclick = () => ceB.openAuditionPopover(bc, { isZh: () => twLang === 'zh' });
        hdrActs.appendChild(bc);
      }
      const bl = document.createElement('button');
      bl.type = 'button'; bl.id = 'twinLangBtn'; bl.setAttribute('data-twin-lang-btn', '1');
      bl.className = 'btn tw-hdr-btn'; bl.textContent = twLang === 'zh' ? 'EN' : '中文';
      bl.onclick = () => {
        twLang = twLang === 'zh' ? 'en' : 'zh';
        document.documentElement.lang = twLang === 'zh' ? 'zh-CN' : 'en';
        try { localStorage.setItem('mlrs_ui_lang_v1', twLang === 'zh' ? 'zh-CN' : 'en'); } catch (_) {}
        if (stBar) stBar.textContent = twT('Tap any button or slide to control live', '点击任意按键或滑动实时控制');
        syncMetaAndOrderCta(); renderCandidateBar(); renderToolbar(); renderRotClutchBar(); sync3dStageLayout();
      };
      hdrActs.appendChild(bl);
      if (isSt) {
        const bn = document.createElement('button');
        bn.type = 'button'; bn.className = 'btn tw-hdr-btn' + (night ? ' active' : '');
        bn.textContent = night ? '☀️' : '🌙'; bn.title = night ? twT('Daylight', '日光') : twT('Night Glow', '夜光');
        bn.onclick = () => { night = !night; renderToolbar(); renderStage(); };
        const bp = document.createElement('button');
        bp.type = 'button'; bp.className = 'btn tw-hdr-btn' + (peel > 0 ? ' active' : '');
        bp.textContent = '◫'; bp.title = twT('X-Ray Peel', '透视');
        bp.onclick = () => { peel = peel > 0 ? 0 : 58; renderToolbar(); renderStage(); };
        hdrActs.appendChild(bn); hdrActs.appendChild(bp);
      }
    }
    if (stBar && stBar.textContent === 'Tap any button or slide to control live' && twLang === 'zh') stBar.textContent = '点击任意按键或滑动实时控制';
    if (!isSt || peel <= 0) { tb.classList.remove('is-open'); tb.innerHTML = ''; return; }
    tb.classList.add('is-open');
    tb.innerHTML = '<span style="font-size:11px;font-weight:700;color:#bae6fd">' + twT('◫ X-Ray Peel', '◫ 透视对比') + '</span>' +
      '<input type="range" id="twPeelRng" min="0" max="100" value="' + peel + '" style="flex:1;max-width:220px;accent-color:#38bdf8"/>' +
      '<span id="twPeelVal" style="font-size:11px;font-family:monospace;min-width:34px;text-align:right">' + peel + '%</span>';
    tb.querySelector('#twPeelRng').oninput = (e) => { peel = Number(e.target.value || 0); const pv = tb.querySelector('#twPeelVal'); if (pv) pv.textContent = peel + '%'; renderStage(); };
  }
  const _origRenderStage = renderStage;
  renderStage = function() { _origRenderStage(); renderRotClutchBar(); requestAnimationFrame(() => { fitTwinSvgToViewport(); setTimeout(fitTwinSvgToViewport, 60); }); };
  window.addEventListener('resize', () => { sync3dStageLayout(); fitTwinSvgToViewport(); }, { passive: true });
  window.addEventListener('orientationchange', () => { setTimeout(() => { sync3dStageLayout(); fitTwinSvgToViewport(); }, 80); }, { passive: true });
  syncMetaAndOrderCta();
  renderCandidateBar();
  renderToolbar();
  renderRotClutchBar();
  renderStage();
})();
</script>
</body>
</html>`;
  }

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
    const z = Number(p.group_id ?? p.zone ?? 1);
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

    if (act === 'smart_scene' && Array.isArray(p.actions)) {
      p.actions.forEach(a => {
        if (!a || typeof a !== 'object') return;
        const aid = String(a.targetHint === 'z8_fountain' ? 'patio_fountain' : (a.targetHint || a.id || ''));
        const patch = { on: a.on !== false, active: a.on !== false };
        if (a.bri !== undefined) patch.brightness = Number(a.bri);
        if (a.position !== undefined) patch.position = Number(a.position);
        if (a.speed !== undefined) patch.speed = Number(a.speed);
        if (a.temp !== undefined) patch.temp = Number(a.temp);
        if (a.mode !== undefined) patch.mode = a.mode;
        if (a.locked !== undefined) patch.locked = Boolean(a.locked);
        if (a.colorTemp !== undefined) patch.colorTemp = Number(a.colorTemp);
        patchDev(aid, patch);
      });
      return updated;
    }

    if ((act === 'set_cover_position' || act === 'position' || act === 'position_inv' || act === 'blind' || act === 'tilt' || act === 'fan' || act === 'volume' || act === 'ac' || act === 'brightness' || act === 'kelvin' || act === 'hue' || act === 'saturation') && (p.targetHint || p.targetId || p.target_id)) {
      const rawKey = String(p.targetHint || p.target_id || p.targetId);
      const virtAlias = { virt_blind_patio: 'z2_blinds', virt_blind_lounge: 'z2_blinds', virt_blind_right_master: 'z1_curtains', virt_blind_left_master: 'z1_curtains' };
      const tKey = this.devices.has(rawKey) ? rawKey : (virtAlias[rawKey] || rawKey);
      const safeNum = Number.isFinite(numVal) ? numVal : 50;
      if (act === 'set_cover_position' || act === 'position' || act === 'position_inv' || act === 'blind') {
        const posVal = Math.max(0, Math.min(100, Math.round(safeNum)));
        patchDev(tKey, { position: posVal, open: posVal > 0, on: posVal > 0, active: posVal > 0 });
      } else if (act === 'tilt') {
        const tVal = Math.max(0, Math.min(100, Math.round(safeNum)));
        patchDev(tKey, { tilt: tVal, on: true, active: true });
      } else if (act === 'fan') {
        const fVal = Math.max(0, Math.min(100, Math.round(safeNum)));
        patchDev(tKey, { speed: fVal, on: fVal > 0, active: fVal > 0 });
      } else if (act === 'volume') {
        const vVal = Math.max(0, Math.min(100, Math.round(safeNum)));
        patchDev(tKey, { volume: vVal, on: true, active: true });
      } else if (act === 'ac') {
        const acVal = Math.max(16, Math.min(30, Number(safeNum.toFixed(1))));
        patchDev(tKey, { temp: acVal, on: true, active: true });
      } else if (act === 'brightness') {
        const bVal = Math.max(0, Math.min(100, Math.round(safeNum)));
        patchDev(tKey, { brightness: bVal, bri: bVal, on: bVal > 0, active: bVal > 0 });
      } else if (act === 'kelvin') {
        const kVal = Math.max(2700, Math.min(6500, Math.round(safeNum)));
        patchDev(tKey, { colorTemp: kVal, kelvin: kVal, on: true, active: true });
      } else if (act === 'hue') {
        const hVal = ((Math.round(safeNum) % 360) + 360) % 360;
        patchDev(tKey, { hue: hVal, on: true, active: true });
      } else if (act === 'saturation') {
        const sVal = Math.max(0, Math.min(100, Math.round(safeNum)));
        patchDev(tKey, { saturation: sVal, on: true, active: true });
      }
      return updated;
    }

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

  _getCertifiedOpcodeRules() {
    if (this._certOpcodeRules) return this._certOpcodeRules;
    let rules = [];
    let compMap = {};
    try {
      const p = path.join(__dirname, 'certified_opcode_rules.json');
      if (fs.existsSync(p)) {
        const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (parsed && Array.isArray(parsed.opcodeRules)) rules = parsed.opcodeRules;
        if (parsed && parsed.companionHexMap && typeof parsed.companionHexMap === 'object') {
          for (const [k, v] of Object.entries(parsed.companionHexMap)) compMap[String(k).toUpperCase()] = v;
        }
      }
    } catch (_) {}
    this._certOpcodeRules = rules;
    this._companionHexMap = compMap;
    return rules;
  }

  _resolveCompanionPrimaryHex(hex) {
    this._getCertifiedOpcodeRules();
    const hxUp = String(hex || '').toUpperCase();
    const hit = this._companionHexMap && this._companionHexMap[hxUp];
    if (hit && hit.primaryHex) return String(hit.primaryHex);
    // Universal MiBoxer ^ 0x0080 companion-hex resolution (C1, U3, Y3, C5, and hybrid remotes)
    if (hxUp.startsWith('0X') && Array.isArray(this.remotes)) {
      const hasDirect = this.remotes.some(r => r && String(r.hex || '').toUpperCase() === hxUp);
      if (!hasDirect) {
        const n = parseInt(hxUp.slice(2), 16);
        if (Number.isFinite(n) && n > 0) {
          const xorHex = '0x' + (n ^ 0x0080).toString(16).toUpperCase().padStart(4, '0');
          const parent = this.remotes.find(r => r && String(r.hex || '').toUpperCase() === xorHex.toUpperCase());
          if (parent) return xorHex;
        }
      }
    }
    return hex;
  }

  _matchCertifiedOpcodeRule(proto, d) {
    if (!d || typeof d !== 'object') return null;
    if (d.button_id === undefined || d.argument === undefined) return null;
    const bId = Number(d.button_id);
    const arg = Number(d.argument);
    if (!Number.isFinite(bId) || !Number.isFinite(arg)) return null;
    const pLow = String(proto || '').toLowerCase();
    const rules = this._getCertifiedOpcodeRules();
    for (let i = 0; i < rules.length; i++) {
      const r = rules[i];
      if (!r || typeof r !== 'object') continue;
      const rProto = String(r.proto || '').toLowerCase();
      if (rProto && pLow && rProto !== pLow) continue;
      if (Number(r.button_id) === bId && Number(r.argument) === arg) return r;
    }
    // Safe built-in fallbacks for K0/C1/FUT089S scenes (0x09/0x89), C2 timers (0x0A), and FUT092 long-press (0x11)
    if ((bId === 9 || bId === 137) && arg >= 0 && arg <= 3) {
      const sNum = arg + 1;
      return {
        model: 'K0',
        proto: pLow || 'fut089',
        button_id: bId,
        argument: arg,
        action: bId === 137 ? `scene_${sNum}_hold` : `scene_${sNum}`,
        gesture: bId === 137 ? 'long' : 'single',
        isNativeHold: bId === 137
      };
    }
    if (bId === 10 && arg >= 0 && arg <= 4) {
      const kTimers = ['timer_0p5h', 'timer_1h', 'timer_2h', 'timer_4h', 'timer_8h'];
      return { model: 'C2', proto: pLow || 'fut089', button_id: bId, argument: arg, action: kTimers[arg], gesture: 'single', isNativeHold: false };
    }
    if (bId === 17 && arg >= 0 && arg <= 19) {
      if (arg <= 17) {
        return {
          model: 'FUT092',
          proto: pLow || 'fut089',
          button_id: bId,
          argument: arg,
          action: arg <= 8 ? 'hold_on_white' : 'night_mode',
          groupId: arg <= 8 ? arg : (arg - 9),
          gesture: 'long',
          isNativeHold: true
        };
      }
      return {
        model: 'FUT088',
        proto: pLow || 'fut089',
        button_id: bId,
        argument: arg,
        action: arg === 18 ? 'delay_off_10m' : 'delay_off_60s',
        aliasAction: arg === 18 ? 'mode_speed_up_hold' : 'mode_speed_down_hold',
        gesture: 'long',
        isNativeHold: true
      };
    }
    return null;
  }

  _onHubRawUpdate(topic, payload) {
    const parts = String(topic || '').trim().split('/');
    if (parts.length < 5 || parts[1] !== 'updates') return false;
    let d; try { d = JSON.parse(payload); } catch (_) { return true; }
    if (!d || typeof d !== 'object') return true;
    const rawHx = parts[2].toUpperCase();
    const origHex = rawHx.startsWith('0X') ? ('0x' + rawHx.slice(2)) : ('0x' + rawHx);
    const hex = this._resolveCompanionPrimaryHex(origHex);
    const proto = String(parts[3] || '').toLowerCase();
    const z = parseInt(parts[4], 10) || 1;
    const certRule = this._matchCertifiedOpcodeRule(proto, d);
    const isCertOpcodePkt = Boolean(certRule);
    let rem = null;
    for (const r of this.remotesByPrefix.values()) {
      if (String(r.hex || '').toUpperCase() === hex.toUpperCase()) {
        if (isCertOpcodePkt) { rem = r; break; }
        // Registered remotes ALREADY publish classified events on <prefix>/zone/<z>/event!
        // Ignoring milight/updates/<hex> here prevents updates (which arrives 2ms earlier) from double-firing!
        return true;
      }
    }
    if (!rem) rem = { hex, hex_id: hex, device_id: parseInt(hex.slice(2), 16) || 0, model: isCertOpcodePkt ? (certRule.model || 'K0') : 'B8', name: hex, remote_type: proto || 'fut089' };
    let act = null, val = undefined, rawGest = 'single';
    if (certRule) {
      act = String(certRule.action || '');
      val = Number.isFinite(Number(certRule.argument)) ? Number(certRule.argument) + 1 : undefined;
      rawGest = certRule.gesture || (certRule.isNativeHold ? 'long' : 'single');
    }
    else if (d.hue !== undefined) { act = 'hue'; val = Number(d.hue); }
    else if (d.saturation !== undefined) { act = 'saturation'; val = Number(d.saturation); }
    else if (d.color_temp !== undefined || d.kelvin !== undefined) { act = 'kelvin'; val = Number(d.color_temp ?? d.kelvin); }
    else if (d.level !== undefined || d.brightness !== undefined) { act = 'brightness'; val = d.level !== undefined ? Number(d.level) : Math.round((Number(d.brightness) / 255) * 100); }
    else if (d.command) {
      const c = String(d.command).toLowerCase();
      if (c === 'white_mode' || c === 'set_white') act = 'set_white';
      else if (proto === 'cct' && c === 'temperature_down') act = 'ring_cct_plus';
      else if (proto === 'cct' && c === 'temperature_up') act = 'ring_cct_minus';
      else if (c === 'brightness_up') act = 'ring_bri_up';
      else if (c === 'brightness_down') act = 'ring_bri_down';
      else act = c;
    }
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
    this._dispatchClassifiedEvent(rem, z, act, val, normPct, 'rf', rawGest, topic, isCertOpcodePkt ? { button_id: d.button_id, argument: Number(d.argument) } : {});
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
    const remProto = String((rem && rem.remote_type) || data.protocol || '').toLowerCase();
    if (remProto === 'cct' && rawActHold === 'temperature_down') rawActHold = 'ring_cct_plus';
    else if (remProto === 'cct' && rawActHold === 'temperature_up') rawActHold = 'ring_cct_minus';
    else if (rawActHold === 'brightness_up') rawActHold = 'ring_bri_up';
    else if (rawActHold === 'brightness_down') rawActHold = 'ring_bri_down';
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
        if (gap < 700 || sinceFire < 650 || (gesture === 'long' && !/^scene_[1-4]_hold$/.test(normAct))) {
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
      } else if (act === 'ring_bri_up' || act === 'ring_cct_plus' || act === 'brightness_up') {
        const np = Math.min(100, (Number(dev.position) || 0) + 15);
        touch(tid, { open: np > 2, position: np });
      } else if (act === 'ring_bri_down' || act === 'ring_cct_minus' || act === 'brightness_down') {
        const np = Math.max(0, (Number(dev.position) || 0) - 15);
        touch(tid, { open: np > 2, position: np });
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
      } else if (act === 'ring_bri_up' || act === 'ring_cct_plus' || act === 'brightness_up') {
        const t = Math.min(30, (Number(dev.targetTemp) || 21) + 1);
        touch(tid, { active: true, targetTemp: t, hvacMode: dev.hvacMode === 'off' ? 'cool' : dev.hvacMode });
      } else if (act === 'ring_bri_down' || act === 'ring_cct_minus' || act === 'brightness_down') {
        const t = Math.max(16, (Number(dev.targetTemp) || 21) - 1);
        touch(tid, { active: true, targetTemp: t, hvacMode: dev.hvacMode === 'off' ? 'cool' : dev.hvacMode });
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
      } else if (act === 'mode_speed_up' || act === 'ring_bri_up' || act === 'ring_cct_plus' || act === 'brightness_up') {
        touch(tid, { active: true, speed: gesture === 'double' ? 100 : Math.min(100, (dev.speed || 40) + 20) });
      } else if (act === 'mode_speed_down' || act === 'ring_bri_down' || act === 'ring_cct_minus' || act === 'brightness_down') {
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
      } else if (act === 'ring_bri_up' || act === 'brightness_up') {
        touch(tid, { on: true, bri: Math.min(100, (Number(dev.bri) || 50) + 15) });
      } else if (act === 'ring_bri_down' || act === 'brightness_down') {
        touch(tid, { on: true, bri: Math.max(5, (Number(dev.bri) || 50) - 15) });
      } else if (act === 'ring_cct_plus') {
        // Cooler (+Kelvin) = lower Mireds
        touch(tid, { on: true, colorMode: 'ct', ct: Math.max(153, (Number(dev.ct) || 260) - 30) });
      } else if (act === 'ring_cct_minus') {
        // Warmer (-Kelvin) = higher Mireds
        touch(tid, { on: true, colorMode: 'ct', ct: Math.min(370, (Number(dev.ct) || 260) + 30) });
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

  async listRealHomebridgeDevices(includeSandboxes = false) {
    const res = await this.hapBinder.discoverAllControllableTargets(includeSandboxes);
    this.externalHomeKitLan = res.externalHomeKitLan || [];
    return res.devices || [];
  }

  _executeMatchingRealRules(remoteHex, z, act, val, normPct, gesture = 'single') {
    const fired = [];
    for (const rule of (this.routing.realRules || [])) {
      if (rule.enabled === false) continue;
      const rOk = (!rule.remoteHex || rule.remoteHex === '*' || String(rule.remoteHex).toUpperCase() === String(remoteHex).toUpperCase());
      const isZA = Boolean(rule.zoneAgnostic || (rule.ruleSpec && rule.ruleSpec.zoneAgnostic));
      const zOk = isZA || rule.zone === '*' || Number(rule.zone) === Number(z);
      const arc = Number(rule.activeRoomCount || 0);
      const modeBOk = !(arc >= 2 && rule.panelMode === 'room_switcher' && Number(z) > arc);
      const gAct = (gesture === 'double' || gesture === 'triple') ? `${act}_${gesture}` : act;
      let isDualLeft = Boolean(rule.dualSlider || (rule.ruleSpec && rule.ruleSpec.dualSlider));
      // NEVER apply dual-mode kelvin<->saturation aliasing on separate-slider models (FUT092 / FUT092-B / B4 / B4-B / T4)!
      const remObjMatch = Array.isArray(this.remotes) ? this.remotes.find(r => r && String(r.hex || '').toUpperCase() === String(remoteHex || '').toUpperCase()) : null;
      const remModUp = String((remObjMatch && (remObjMatch.visual_model || remObjMatch.model)) || rule.model || '').toUpperCase();
      if (/^(FUT092|B4|T4)(-B)?$/.test(remModUp)) isDualLeft = false;
      const dualLeftOk = isDualLeft && ['kelvin', 'color_temp', 'saturation', 'sat_bar', 'left_slider'].includes(String(rule.control || '').toLowerCase()) && ['kelvin', 'color_temp', 'saturation'].includes(String(act || '').toLowerCase());
      const rc = String(rule.control || '').toLowerCase();
      const actLow = String(act || '').toLowerCase();
      const aliasOk = (rc === 'btn_power' && ['on', 'off', 'night_mode'].includes(actLow))
        || (['hold_on_white', 'white_mode', 'set_white'].includes(rc) && ['hold_on_white', 'white_mode', 'set_white'].includes(actLow))
        || (['ring_cct_plus', 'temperature_down'].includes(rc) && ['ring_cct_plus', 'temperature_down'].includes(actLow))
        || (['ring_cct_minus', 'temperature_up'].includes(rc) && ['ring_cct_minus', 'temperature_up'].includes(actLow))
        || (['ring_bri_up', 'brightness_up'].includes(rc) && ['ring_bri_up', 'brightness_up'].includes(actLow))
        || (['ring_bri_down', 'brightness_down'].includes(rc) && ['ring_bri_down', 'brightness_down'].includes(actLow));
      const aOk = (rule.control === '*' || rule.control === gAct || (gesture === 'single' && rule.control === act) || dualLeftOk || aliasOk);
      if (rOk && zOk && modeBOk && aOk) {
        const effNormPct = (act === 'hue' && val !== undefined && !isNaN(Number(val)))
          ? Math.round((((Number(val) === 360 ? 360 : (Number(val) % 360)) / 360) * 100))
          : normPct;
        this.executeSingleRealRule(rule, act, val, effNormPct);
        fired.push(rule.name || rule.id);
      }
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
      this.hapBinder.executeHapTarget(rule.hapTarget, rule.hapOperation || 'follow', incomingAct, pct, deg, rule.ruleSpec || null);
    } else if (rule.targetType === 'apple_tv_proxy') {
      this.emit('appleHomeProxyEvent', {
        proxyId: rule.proxyId || `proxy_${rule.remoteHex}_z${rule.zone}`,
        proxyName: rule.proxyName || rule.name || 'Apple Home Proxy',
        action: incomingAct,
        pct,
        deg
      });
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

      if (req.method === 'GET' && u.pathname.startsWith('/models/')) {
        const safeName = path.basename(u.pathname);
        const fp = path.join(__dirname, 'models', safeName);
        if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
          const ext = path.extname(safeName).toLowerCase();
          const mime = ext === '.glb' ? 'model/gltf-binary' : (ext === '.json' ? 'application/json' : 'application/javascript; charset=utf-8');
          res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': (ext === '.json' || ext === '.js' || ext === '.html') ? 'no-cache' : 'public, max-age=86400', 'Access-Control-Allow-Origin': '*' });
          fs.createReadStream(fp).pipe(res);
          return;
        }
        res.writeHead(404); res.end('Not found'); return;
      }
      // [MLRS_STATIC_MODELS_ROUTE_V1] Serve /models/*.glb, GLTFLoader.js, SkeletonUtils.js & manifest.json
      if (req.method === 'GET' && (new URL(req.url || '/', 'http://localhost').pathname).startsWith('/models/')) {
        const relName = path.basename((new URL(req.url || '/', 'http://localhost').pathname));
        const modPath = path.join(__dirname, 'models', relName);
        if (fs.existsSync(modPath) && fs.statSync(modPath).isFile()) {
          const ext = path.extname(relName).toLowerCase();
          const ctype = ext === '.glb' ? 'model/gltf-binary'
                      : ext === '.json' ? 'application/json; charset=utf-8'
                      : 'application/javascript; charset=utf-8';
          res.writeHead(200, {
            'Content-Type': ctype,
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'public, max-age=3600'
          });
          fs.createReadStream(modPath).pipe(res);
          return;
        }
      }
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
        res.writeHead(200, { 'Content-Type': 'application/json', "Connection": "close" }); res.end(JSON.stringify({ devices: await this.listRealHomebridgeDevices(u.searchParams.get('sandboxes') === '1'), externalHomeKitLan: this.externalHomeKitLan || [] }));
      } else if (req.method === 'POST' && u.pathname === '/api/test_rule') {
        const b = await readJson();
        if (!b || !b.rule) {
          res.writeHead(400, { 'Content-Type': 'application/json', "Connection": "close" });
          res.end(JSON.stringify({ ok: false, error: 'Missing rule payload' }));
        } else {
          const rs = b.rule.ruleSpec || {};
          const direct = String(rs.blindDirectCmd || '').toLowerCase();
          const hasFanB = (rs.fanTestBucket !== undefined && rs.fanTestBucket !== null);
          const fanN = Math.max(2, Math.min(12, Number((rs.fanConfig && rs.fanConfig.speedCount) || rs.fanSpeedCount || 6) || 6));
          const effCtrl = direct === 'up' ? 'on' : (direct === 'down' ? 'off' : (direct === 'stop' ? 'stop' : (b.rule.control === '*' ? 'on' : (b.rule.control || 'on'))));
          const effPct = hasFanB
            ? (Number(rs.fanTestBucket) <= 0 ? 0 : Math.round((Number(rs.fanTestBucket) * 100) / fanN))
            : ((typeof rs.blindTargetPct === 'number') ? rs.blindTargetPct : ((typeof rs.testPct === 'number') ? rs.testPct : null));
          const rawVal = direct === 'up' ? 255 : (direct === 'down' ? 0 : (effPct !== null ? Math.round((effPct / 100) * 255) : 180));
          this.executeSingleRealRule(b.rule, effCtrl, rawVal, effPct !== null ? effPct : undefined);
          const tName = (b.rule.hapTarget && b.rule.hapTarget.name) || rs.deviceName || b.rule.entity_id || 'target';
          const svc = hasFanB
            ? (Number(rs.fanTestBucket) <= 0 ? (`HAP fan.turn_off → ${tName}`) : (`HAP fan.set_percentage(${effPct}%) → ${tName}`))
            : (direct ? (`HAP cover.${direct} → ${tName}`) : (effPct !== null ? (`HAP TargetPosition(${effPct}%) → ${tName}`) : (`HAP ${effCtrl} → ${tName}`)));
          res.writeHead(200, { 'Content-Type': 'application/json', "Connection": "close" });
          res.end(JSON.stringify({ ok: true, service: svc, pct: effPct }));
        }
      } else if (req.method === 'GET' && (u.pathname === '/miboxer_catalog.js' || u.pathname === '/remote_studio.js')) {
        const jsFile = path.join(__dirname, u.pathname.slice(1));
        fs.readFile(jsFile, 'utf8', (err, jsTxt) => {
          if (err) { res.writeHead(404); res.end('// not found'); return; }
          res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(jsTxt);
        });
      } else if (req.method === 'OPTIONS' && u.pathname.startsWith('/api/')) {
        res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' });
        res.end();
      } else if (req.method === 'GET' && u.pathname === '/guide/k0') {
        const gPath = path.join(__dirname, 'guide_k0.html');
        fs.readFile(gPath, 'utf8', (err, html) => {
          if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('K0 Owner Guide not deployed yet'); return; }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(html);
        });
      } else if (u.pathname.startsWith('/api/hub_proxy/')) {
        const cleanSub = u.pathname.slice('/api/hub_proxy/'.length).replace(/^\/+/, '');
        const allowed = ['aliases', 'settings', 'gateways', 'transitions', 'about', 'api/remotes', 'studio/'];
        const okPath = Boolean(cleanSub) && !cleanSub.includes('..') && !cleanSub.includes('\\') && allowed.some((p) => p.endsWith('/') ? cleanSub.startsWith(p) : (cleanSub === p || cleanSub.startsWith(p + '/')));
        if (!okPath) {
          res.writeHead(403, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ ok: false, error: 'hub_proxy_path_denied' }));
          return;
        }
        const rawBodyChunks = [];
        if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
          await new Promise((rDone) => { req.on('data', (c) => rawBodyChunks.push(c)); req.on('end', rDone); });
        }
        const bodyBuf = Buffer.concat(rawBodyChunks);
        try {
          const hu = new URL(`${String(this.hubUrl || 'http://192.168.7.121').replace(/\/+$/, '')}/${cleanSub}${u.search || ''}`);
          const hReq = http.request({
            hostname: hu.hostname,
            port: Number(hu.port || 80),
            path: hu.pathname + hu.search,
            method: req.method,
            timeout: 6000,
            headers: Object.assign(
              { Connection: 'close' },
              bodyBuf.length ? { 'Content-Type': req.headers['content-type'] || 'application/json', 'Content-Length': bodyBuf.length } : {}
            )
          }, (hRes) => {
            const outChunks = [];
            hRes.on('data', (c) => outChunks.push(c));
            hRes.on('end', () => {
              const ct = String((hRes.headers && hRes.headers['content-type']) || 'application/json');
              res.writeHead(hRes.statusCode || 200, { 'Content-Type': ct, 'Connection': 'close', 'Access-Control-Allow-Origin': '*' });
              res.end(Buffer.concat(outChunks));
            });
          });
          hReq.on('timeout', () => { hReq.destroy(); res.writeHead(504, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }); res.end(JSON.stringify({ ok: false, error: 'timeout' })); });
          hReq.on('error', (err) => { res.writeHead(502, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }); res.end(JSON.stringify({ ok: false, error: err.message })); });
          if (bodyBuf.length) hReq.write(bodyBuf);
          hReq.end();
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ ok: false, error: err.message }));
        }
        return;
      } else if (req.method === 'GET' && u.pathname === '/api/twin_token') {
        const tok = this._getOrCreateTwinToken();
        res.writeHead(200, { 'Content-Type': 'application/json', "Connection": "close", 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ ok: true, token: tok }));
      } else if (req.method === 'GET' && u.pathname === '/twin') {
        const map = this._loadPublishedRemotesStore();
        const qId = String(u.searchParams.get('remote') || '').trim();
        const qModel = String(u.searchParams.get('model') || '').trim().toUpperCase();
        const qCands = String(u.searchParams.get('candidates') || '').split(',').map(x => x.trim().toUpperCase()).filter(x => x && !['B6','C6','C9','C10'].includes(x));
        const qTryOut = String(u.searchParams.get('tryout') || '') === '1';
        const found = map.get(qId.toUpperCase())
          || map.get(qId.replace(/[^a-zA-Z0-9_-]/g, '_').toUpperCase())
          || (Array.isArray(this.remotes) ? this.remotes.find(r => r && (String(r.hex || '').toUpperCase() === qId.toUpperCase() || String(r.id || '').toUpperCase() === qId.toUpperCase())) : null)
          || { id: qId || 'FUT089', name: qId || 'Virtual Remote', baseModelId: qModel || (qCands[0] || (/^B\d|^FUT|^K\d|^S\d/i.test(qId) ? qId.toUpperCase() : 'FUT089')), hexId: qId.toUpperCase(), facia: qTryOut ? { v: 2, enabled: true, theme: 'matte_black', panelTitle: 'VIRTUAL TRY-OUT', isVirtualTryOut: true, candidateModels: qCands, pads: {} } : null };
        const srcCands = qCands.length ? qCands : (Array.isArray(found.candidateModels) ? found.candidateModels : (found.facia && Array.isArray(found.facia.candidateModels) ? found.facia.candidateModels : []));
        const normRem = {
          id: found.id || found.hex || qId,
          name: found.name || qModel || found.visual_model || found.baseModelId || qId,
          baseModelId: qModel || found.visual_model || found.baseModelId || found.base_model || found.model || 'FUT089',
          model: qModel || found.visual_model || found.model || found.baseModelId || 'FUT089',
          hexId: String(found.hexId || found.hex || qId || '').toUpperCase(),
          device_id: found.device_id || 0,
          remote_type: found.remote_type || 'fut089',
          num_zones: found.num_zones || 8,
          relayTargetHex: String(found.relayTargetHex || found.linked_hex_id || '').toUpperCase(),
          isVirtualTryOut: Boolean(qTryOut || found.isVirtualTryOut || (found.facia && found.facia.isVirtualTryOut)),
          candidateModels: srcCands,
          facia: found.facia || null,
          sharedSurfaceMode: found.sharedSurfaceMode || (found.facia && found.facia.sharedSurfaceMode) || '',
          groupAcceptMap: found.groupAcceptMap || (found.facia && found.facia.groupAcceptMap) || null,
          surfaceBindings: found.surfaceBindings || null,
          smartScenes: Array.isArray(found.smartScenes) ? found.smartScenes : [],
          touchZones: found.touchZones || found.touch_zones || null
        };
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(this._renderTwinRemoteHtml(normRem, this._getOrCreateTwinToken()));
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
      } else if (req.method === 'POST' && u.pathname === '/api/hap_dispatch') {
        const remoteAddr = String((req.socket && req.socket.remoteAddress) || '');
        const isLoopback = (remoteAddr === '127.0.0.1' || remoteAddr === '::1' || remoteAddr === '::ffff:127.0.0.1');
        const tokHeader = String(req.headers['x-twin-token'] || u.searchParams.get('token') || '');
        const expectedTok = String(this._getOrCreateTwinToken() || '');
        const cryptoMod = require('crypto');
        let tokOk = false;
        if (tokHeader && expectedTok && tokHeader.length === expectedTok.length) {
          try { tokOk = cryptoMod.timingSafeEqual(Buffer.from(tokHeader), Buffer.from(expectedTok)); } catch (_) { tokOk = false; }
        }
        if (!isLoopback && !tokOk) {
          res.writeHead(403, { 'Content-Type': 'application/json', 'Connection': 'close' });
          res.end(JSON.stringify({ ok: false, error: 'forbidden' }));
          return;
        }
        const b = await readJson();
        const key = String(b.key || b.deviceId || '');
        const aid = Number(b.aid || 0);
        // Never trust client-supplied host/port/IIDs (prevents SSRF & HAP PIN leak) — always resolve server-side!
        if (!this._lastHapCache || !this._lastHapCache.length) {
          this._lastHapCache = await this.listRealHomebridgeDevices(false).catch(() => []);
        }
        let ht = (this._lastHapCache || []).find((d) => (key && d.key === key) || (aid > 0 && Number(d.aid) === aid)) || null;
        if (!ht) {
          this._lastHapCache = await this.listRealHomebridgeDevices(false).catch(() => []);
          ht = (this._lastHapCache || []).find((d) => (key && d.key === key) || (aid > 0 && Number(d.aid) === aid)) || null;
        }
        if (!ht || !ht.aid) {
          res.writeHead(404, { 'Content-Type': 'application/json', 'Connection': 'close' });
          res.end(JSON.stringify({ ok: false, error: 'hap_target_not_found', key }));
        } else {
          const actRaw = String(b.action || '').toLowerCase();
          const pl = (b.payload && typeof b.payload === 'object') ? b.payload : {};
          let effAct = actRaw;
          let effPct = 50;
          const ruleSpec = {};
          if (actRaw === 'mode' || actRaw === 'set_hvac_mode') { effAct = 'set_hvac_mode'; ruleSpec.hvacMode = pl.mode || pl.hvac_mode || 'cool'; }
          else if (actRaw === 'temperature' || actRaw === 'set_temperature') { effAct = 'set_temperature'; ruleSpec.temperature = pl.targetTemp ?? pl.temperature; }
          else if (actRaw === 'fan_mode' || actRaw === 'set_fan_mode') { effAct = 'set_fan_mode'; ruleSpec.fanMode = pl.fanSpeed || pl.fan_mode || 'auto'; }
          else if (actRaw === 'swing_mode' || actRaw === 'set_swing_mode') { effAct = 'set_swing_mode'; ruleSpec.swingMode = pl.swing_mode !== undefined ? pl.swing_mode : (pl.swing ? 'on' : 'off'); }
          else if (actRaw === 'toggle') { effAct = pl.isOn === false ? 'off' : 'on'; if (pl.speed !== undefined) effPct = Number(pl.speed); }
          else if (actRaw === 'speed') { effAct = 'brightness'; effPct = Number(pl.speed ?? pl.percentage ?? 50); }
          else if (actRaw === 'position') { effAct = 'slider'; effPct = Number(pl.position ?? 50); }
          else if (actRaw === 'open' || actRaw === 'unlock') { effAct = 'on'; effPct = 100; }
          else if (actRaw === 'close' || actRaw === 'lock') { effAct = 'off'; effPct = 0; }
          this.hapBinder.executeHapTarget(ht, 'direct', effAct, effPct, 0, ruleSpec);
          res.writeHead(200, { 'Content-Type': 'application/json', 'Connection': 'close' });
          res.end(JSON.stringify({ ok: true, key: ht.key, aid: ht.aid, action: effAct }));
        }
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
            } else if (op === 'events') {
              const sinceId = Math.max(0, Number(payload.since || 0) || 0);
              const evData = await hReq(`/api/remotes/events?since=${sinceId}`, 'GET').catch(() => ({ latest_event_id: 0, events: [] }));
              const hubHost = String(this.hubUrl || '').replace(/^https?:\/\//i, '').replace(/\/+$/, '');
              out = Object.assign({ ok: true, hub_url: this.hubUrl, hub_host: hubHost }, evData || {});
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
      } else if (req.method === 'POST' && (u.pathname === '/api/virtual_send' || u.pathname === '/api/twin_act')) {
        const p = await readJson();
        const rawHx = String(p.hexId || p.hex || '').replace(/^0x/i, '');
        const devId = Number((rawHx ? parseInt(rawHx, 16) : 0) || p.device_id || 0), hex = '0x' + devId.toString(16).toUpperCase().padStart(4, '0'), z = Number(p.group_id ?? p.zone ?? 1);
        this.uiTxMarks.set(`${hex}:${z}`, { ts: Date.now(), act: String(p.action || '').toLowerCase(), uiPct: p.value !== undefined ? Number(p.value) : null });
        const updated = this.executeLocalVirtualSend(p);
        try {
          if (typeof this._broadcastSse === 'function') {
            this._broadcastSse('twin_act', { hexId: hex, zone: z, action: String(p.action || '').toLowerCase(), value: p.value, targetId: p.targetId, targetHint: p.targetHint, remote: p.remote || p.id || hex, ts: Date.now() });
          }
        } catch (_) {}
        res.writeHead(200, { 'Content-Type': 'application/json', "Connection": "close", 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ ok: true, updated, dispatched: p.targetId ? `${p.action} ${p.targetId}=${p.value ?? ''}` : `${hex}/Z${z} ${p.action}` }));
        if (devId > 0 && devId < 0x8A11 && u.pathname === '/api/virtual_send' && !p.targetId) {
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
