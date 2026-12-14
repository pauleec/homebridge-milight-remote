'use strict';

const fs = require('fs');
const os = require('os');
const http = require('http');
const { HomebridgePluginUiServer } = require('@homebridge/plugin-ui-utils');

function detectLanIp() {
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const iface of (list || [])) {
      if (iface.family === 'IPv4' && !iface.internal) return iface.address;
    }
  }
  return '127.0.0.1';
}

class MiLightRemoteUiServer extends HomebridgePluginUiServer {
  constructor() {
    super();
    this.onRequest('/host-info', async () => {
      const cfg = this._readPlatformConfig();
      return { lanIp: detectLanIp(), twinPort: Number(cfg.twinPort) || 8588, hubUrl: String(cfg.hubUrl || 'http://milight-hub.local').replace(/\/+$/, '') };
    });
const stampHbFacia = (facia, extraHasNonMiLight = false) => {
      if (!facia || typeof facia !== 'object') return facia;
      const NON_LIGHT_ICONS = new Set([
        'fan', 'blinds', 'curtains', 'shade', 'roller', 'ac', 'snowflake', 'climate', 'thermometer',
        'heater', 'radiator', 'speaker', 'sonos', 'music', 'tv', 'garage', 'garage_door', 'gate',
        'lock', 'shield', 'shield_home', 'sprinkler', 'water', 'lawn', 'pool', 'kettle', 'coffee', 'vacuum'
      ]);
      const NON_LIGHT_WORDS = /\b(fan|blind|curtain|shutter|sheer|blockout|ac|aircon|climate|temp|heater|radiator|sonos|speaker|vol|tv|garage|gate|lock|lockdown|sprinkler|lawn|pool|kettle)\b/i;
      let hasNonMiLight = Boolean(extraHasNonMiLight);
      const pads = facia.pads && typeof facia.pads === 'object' ? Object.values(facia.pads) : [];
      for (const p of pads) {
        if (hasNonMiLight) break;
        if (!p || p.style === 'blank') continue;
        if (p.hb_accessory || p.hb_aid || (p.multifunc && p.multifunc.enabled)) { hasNonMiLight = true; break; }
        if (p.sliderGraphic && p.sliderGraphic !== 'brightness' && p.sliderGraphic !== 'cct') { hasNonMiLight = true; break; }
        if (p.icon && NON_LIGHT_ICONS.has(String(p.icon).toLowerCase())) { hasNonMiLight = true; break; }
        if (NON_LIGHT_WORDS.test(`${p.label || ''} ${p.sublabel || ''}`)) { hasNonMiLight = true; break; }
      }
      facia.has_non_milight_bindings = hasNonMiLight;
      facia.managed_by = hasNonMiLight ? 'smarthome' : 'milight_only';
      facia.managed_platform = hasNonMiLight ? 'homebridge' : 'milight_hub';
      return facia;
    };

    this.onRequest('/remote-upsert', async (payload) => {
      const cfg = this._readPlatformConfig();
      const p = Number(cfg.twinPort) || 8588;
      const hubUrl = String(cfg.hubUrl || 'http://milight-hub.local').replace(/\/+$/, '');
      if (payload && payload.facia) {
        payload.facia = stampHbFacia(payload.facia, Array.isArray(payload.suggested_bindings) && payload.suggested_bindings.length > 0);
      }
      const res = await this._httpPostJson(`${hubUrl}/api/remotes`, payload || {});
      try { await this._httpPostJson(`http://127.0.0.1:${p}/api/remotes/upsert_cache`, payload || {}); } catch (_) {}
      return res;
    });
    this.onRequest('/remotes', async () => {
      const cfg = this._readPlatformConfig();
      const hubUrl = String(cfg.hubUrl || 'http://192.168.7.121').replace(/\/+$/, '');
      return await this._fetchOrHealRemotes(hubUrl, Number(cfg.twinPort) || 8588);
    });
    this.onRequest('/last-event', async () => {
      const hubUrl = String(this._readPlatformConfig().hubUrl || 'http://milight-hub.local').replace(/\/+$/, '');
      try { return await this._httpGetJson(`${hubUrl}/api/remotes/last_seen`); } catch (e) { return { error: e.message }; }
    });
    this.onRequest('/twin-state', async () => {
      const p = Number(this._readPlatformConfig().twinPort) || 8588;
      try { return await this._httpGetJson(`http://127.0.0.1:${p}/api/state`); } catch (e) { return { devices: [] }; }
    });
    this.onRequest('/twin-cmd', async (payload) => {
      const p = Number(this._readPlatformConfig().twinPort) || 8588;
      try { return await this._httpPostJson(`http://127.0.0.1:${p}/api/command`, payload || {}); } catch (e) { return { error: e.message }; }
    });
    this.onRequest('/routing-get', async () => {
      const p = Number(this._readPlatformConfig().twinPort) || 8588;
      try { return await this._httpGetJson(`http://127.0.0.1:${p}/api/routing`); } catch (e) { return { error: e.message }; }
    });
    this.onRequest('/routing-save', async (payload) => {
      const cfg = this._readPlatformConfig();
      const p = Number(cfg.twinPort) || 8588;
      const hubUrl = String(cfg.hubUrl || 'http://milight-hub.local').replace(/\/+$/, '');
      try {
        const res = await this._httpPostJson('http://127.0.0.1:' + p + '/api/routing', payload || {});
        const rules = Array.isArray(payload && payload.rules) ? payload.rules : [];
        const hexSet = new Set();
        for (const r of rules) {
          if (r && r.remote_hex && (r.hb_aid || r.accessory_id || (r.target_domain && r.target_domain !== 'milight'))) {
            hexSet.add(String(r.remote_hex).toUpperCase());
          }
        }
        for (const hx of hexSet) {
          await this._httpPostJson(hubUrl + '/api/remotes/studio_meta', {
            hex_id: hx,
            managed_by: 'smarthome',
            managed_platform: 'homebridge',
            has_non_milight_bindings: true
          }).catch(() => {});
        }
        return res;
      } catch (e) { return { error: e.message }; }
    });
    this.onRequest('/routing-reset', async () => {
      const p = Number(this._readPlatformConfig().twinPort) || 8588;
      try { return await this._httpPostJson(`http://127.0.0.1:${p}/api/routing/reset_defaults`, {}); } catch (e) { return { error: e.message }; }
    });
    this.onRequest('/real-devices', async () => {
      const p = Number(this._readPlatformConfig().twinPort) || 8588;
      try { return await this._httpGetJson(`http://127.0.0.1:${p}/api/real_devices`); } catch (_) { return { devices: [] }; }
    });
    this.onRequest('/test-rule', async (payload) => {
      const p = Number(this._readPlatformConfig().twinPort) || 8588;
      try { return await this._httpPostJson(`http://127.0.0.1:${p}/api/test_rule`, payload || {}); } catch (e) { return { error: e.message }; }
    });
    this.onRequest('/virtual-send', async (payload) => {
      const cfg = this._readPlatformConfig();
      const p = Number(cfg.twinPort) || 8588;
      const hubUrl = String(cfg.hubUrl || 'http://milight-hub.local').replace(/\/+$/, '');
      try { return await this._httpPostJson(`http://127.0.0.1:${p}/api/virtual_send`, payload || {}); }
      catch (_) { return await this._httpPostJson(`${hubUrl}/api/remotes/virtual_send`, payload || {}); }
    });
    this.onRequest('/studio-meta', async (payload) => {
      const hubUrl = String(this._readPlatformConfig().hubUrl || 'http://milight-hub.local').replace(/\/+$/, '');
      try {
        if (payload && (payload.hex_id || payload.device_id)) {
          return await this._httpPostJson(`${hubUrl}/api/remotes/studio_meta`, payload);
        }
        return await this._httpGetJson(`${hubUrl}/api/remotes/studio_meta`);
      } catch (e) { return { error: e.message }; }
    });
    this.onRequest('/custom-models', async () => {
      const hubUrl = String(this._readPlatformConfig().hubUrl || 'http://milight-hub.local').replace(/\/+$/, '');
      try { return await this._httpGetJson(`${hubUrl}/api/remotes/custom_models`); } catch (e) { return []; }
    });
    this.onRequest('/plumbing-doctor', async (payload) => {
      const cfg = this._readPlatformConfig();
      const p = Number(cfg.twinPort) || 8588;
      const hubUrl = String(cfg.hubUrl || 'http://192.168.7.121').replace(/\/+$/, '');
      const op = String((payload && payload.op) || 'snapshot');
      const httpPutJson = (urlStr, bodyObj) => new Promise((resolve, reject) => {
        const data = JSON.stringify(bodyObj || {});
        const u = new URL(urlStr);
        const req = http.request({
          hostname: u.hostname, port: u.port || 80, path: u.pathname + u.search,
          method: 'PUT', timeout: 4000,
          headers: { 'Content-Type': 'application/json', 'Connection': 'close', 'Content-Length': Buffer.byteLength(data) }
        }, (res) => {
          let b = ''; res.on('data', (d) => (b += d));
          res.on('end', () => { try { resolve(JSON.parse(b)); } catch (_) { resolve({ ok: res.statusCode < 400 }); } });
        });
        req.on('error', reject);
        req.on('timeout', () => { req.destroy(); reject(new Error('PUT timeout')); });
        req.write(data); req.end();
      });
      try {
        if (op === 'snapshot') {
          const [remotes, studio_meta, settings, about, last_seen, routing] = await Promise.all([
            this._fetchOrHealRemotes(hubUrl, p).catch(() => []),
            this._httpGetJson(`${hubUrl}/api/remotes/studio_meta`).catch(() => ({})),
            this._httpGetJson(`${hubUrl}/settings`).catch(() => ({})),
            this._httpGetJson(`${hubUrl}/about`).catch(() => ({})),
            this._httpGetJson(`${hubUrl}/api/remotes/last_seen`).catch(() => ({})),
            this._httpGetJson(`http://127.0.0.1:${p}/api/routing`).catch(() => null)
          ]);
          return { surface: 'homebridge', smartHomeAvailable: true, remotes, studio_meta, settings, about, last_seen, routing };
        }
        if (op === 'sniff') {
          const [about, last_seen] = await Promise.all([
            this._httpGetJson(`${hubUrl}/about`).catch(() => ({})),
            this._httpGetJson(`${hubUrl}/api/remotes/last_seen`).catch(() => ({}))
          ]);
          return { about, last_seen };
        }
        if (op === 'save_remote') {
          const r = await this._httpPostJson(`${hubUrl}/api/remotes`, payload.remote || {});
          await this._httpPostJson(`http://127.0.0.1:${p}/api/remotes/upsert_cache`, payload.remote || {}).catch(() => {});
          return r;
        }
        if (op === 'save_meta') return await this._httpPostJson(`${hubUrl}/api/remotes/studio_meta`, payload.meta || {});
        if (op === 'save_settings') return await httpPutJson(`${hubUrl}/settings`, payload.settings || {});
        if (op === 'save_routing') return await this._httpPostJson(`http://127.0.0.1:${p}/api/routing`, payload.routing || {});
        if (op === 'virtual_send') return await this._httpPostJson(`${hubUrl}/api/remotes/virtual_send`, payload.cmd || {});
        return { error: 'Unknown op ' + op };
      } catch (e) { return { error: e.message }; }
    });
    
    this.onRequest('/duplex-health', async () => {
      const persistDir = path.join(this.homebridgeStoragePath, 'persist');
      const readJsonSafe = (fn) => {
        try {
          const fp = path.join(persistDir, fn);
          return fs.existsSync(fp) ? JSON.parse(fs.readFileSync(fp, 'utf8')) : null;
        } catch (_) { return null; }
      };
      return {
        alexa_sh: readJsonSafe('alexa-duplex-health.json'),
        google_sh: readJsonSafe('gsh-duplex-health.json')
      };
    });

    this.ready();
  }

_shadowPath() {
    const dir = this.homebridgeStoragePath || '/var/lib/homebridge';
    return require('path').join(dir, 'milight_remotes_shadow.json');
  }
  _readShadowRemotes() {
    try {
      const raw = JSON.parse(fs.readFileSync(this._shadowPath(), 'utf8'));
      return Array.isArray(raw.remotes) ? raw.remotes : (Array.isArray(raw) ? raw : []);
    } catch (_) { return []; }
  }
  _writeShadowRemotes(list) {
    if (!Array.isArray(list) || list.length === 0) return;
    try {
      const p = this._shadowPath();
      fs.writeFileSync(p + '.tmp', JSON.stringify({ updated_at: Math.floor(Date.now() / 1000), remotes: list }, null, 2));
      fs.renameSync(p + '.tmp', p);
    } catch (_) {}
  }
  async _fetchOrHealRemotes(hubUrl, twinPort) {
    const shadow = this._readShadowRemotes();
    let live = [];
    try {
      const d = await this._httpGetJson(`${hubUrl}/api/remotes`);
      if (Array.isArray(d)) live = d;
    } catch (_) {}
    // Auto-heal if Hub booted empty (or reset to 1 default remote while shadow has >= 2 remotes)
    const hubLooksWiped = (live.length === 0 && shadow.length > 0)
      || (live.length === 1 && shadow.length >= 2 && Number(live[0].device_id) === 0x125C);
    if (hubLooksWiped) {
      for (const r of shadow) {
        try {
          await this._httpPostJson(`${hubUrl}/api/remotes`, r);
          if (twinPort) await this._httpPostJson(`http://127.0.0.1:${twinPort}/api/remotes/upsert_cache`, r).catch(() => {});
        } catch (_) {}
      }
      return shadow;
    }
    if (live.length > 0) {
      this._writeShadowRemotes(live);
      return live;
    }
    return shadow;
  }

  _readPlatformConfig() {
    try {
      const cfgPath = process.env.UIX_CONFIG_PATH || '/var/lib/homebridge/config.json';
      const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      const plats = raw.platforms || [];
      const phys = plats.find((p) => p.platform === 'MiLightStudioHub' || p.platform === 'MiLightRemotePlatform') || {};
      const twin = plats.find((p) => p.platform === 'MiLight3DTwinSandbox') || {};
      return Object.assign({}, twin, phys, {
        hubUrl: phys.hubUrl || twin.hubUrl || 'http://192.168.7.121',
        twinPort: Number(twin.twinPort || phys.twinPort) || 8588
      });
    } catch (_) { return { hubUrl: 'http://192.168.7.121', twinPort: 8588 }; }
  }

  _httpGetJson(urlStr) {
    return new Promise((resolve, reject) => {
      const req = http.get(urlStr, { timeout: 2500 }, (res) => {
        let b = ''; res.on('data', (d) => (b += d));
        res.on('end', () => { try { resolve(JSON.parse(b)); } catch (_) { resolve({}); } });
      });
      req.on('error', reject);
      req.on('timeout', () => { req.destroy(); reject(new Error('Timeout')); });
    });
  }

  _httpPostJson(urlStr, payload) {
    return new Promise((resolve, reject) => {
      const data = JSON.stringify(payload || {});
      const u = new URL(urlStr);
      const req = http.request({
        hostname: u.hostname, port: u.port || 80, path: u.pathname + u.search,
        method: 'POST', timeout: 3000,
        headers: { 'Content-Type': 'application/json', "Connection": "close", 'Content-Length': Buffer.byteLength(data) }
      }, (res) => {
        let b = ''; res.on('data', (d) => (b += d));
        res.on('end', () => { try { resolve(JSON.parse(b)); } catch (_) { resolve({ status: res.statusCode, body: b }); } });
      });
      req.on('error', reject);
      req.on('timeout', () => { req.destroy(); reject(new Error('POST timeout')); });
      req.write(data); req.end();
    });
  }
}

(() => new MiLightRemoteUiServer())();
