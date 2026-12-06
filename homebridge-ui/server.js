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
      const hubUrl = String(this._readPlatformConfig().hubUrl || 'http://milight-hub.local').replace(/\/+$/, '');
      try { const d = await this._httpGetJson(`${hubUrl}/api/remotes`); return Array.isArray(d) ? d : []; } catch (e) { return { error: e.message, remotes: [] }; }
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
    this.ready();
  }

  _readPlatformConfig() {
    try {
      const cfgPath = process.env.UIX_CONFIG_PATH || '/var/lib/homebridge/config.json';
      const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      return (raw.platforms || []).find((p) => p.platform === 'MiLightRemotePlatform') || {};
    } catch (_) { return {}; }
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
