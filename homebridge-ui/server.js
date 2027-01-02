'use strict';

const fs = require('fs');
const path = require('path');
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
    const isHaExclusiveRemote = (r, studioMeta) => {
      if (!r || typeof r !== 'object') return false;
      const devId = Number(r.device_id || 0);
      const hxU = String(r.hex_id || r.hex || (devId ? ('0X' + devId.toString(16).toUpperCase().padStart(4, '0')) : '')).toUpperCase().replace(/^0X/, '0X');
      const m = (studioMeta && (studioMeta[hxU] || studioMeta['0x' + hxU.slice(2)])) || {};
      const f = (r.facia && typeof r.facia === 'object') ? r.facia : ((m.facia && typeof m.facia === 'object') ? m.facia : {});
      const plat = String(r.managed_platform || m.managed_platform || f.managed_platform || '').toLowerCase().trim();
      if (plat === 'homeassistant' || plat === 'ha' || plat === 'home_assistant') return true;
      if (hxU.startsWith('0X3DA') || hxU.startsWith('0X3DC') || hxU.startsWith('0X3DE') || hxU.startsWith('0X3DF')) return true;
      const pads = (f && f.pads && typeof f.pads === 'object') ? Object.values(f.pads) : [];
      if (pads.some((p) => p && (p.entity_id || (p.smartBind && p.smartBind.entity_id)))) return true;
      return false;
    };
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
    this.onRequest('/dispatch', async (payload) => {
      const p = Number(this._readPlatformConfig().twinPort) || 8588;
      const body = (payload && typeof payload === 'object') ? payload : {};
      try {
        if (body.isVirtual3d && !body.hapTarget && !body.key) {
          return await this._httpPostJson(`http://127.0.0.1:${p}/api/command`, Object.assign({ id: body.deviceId }, body.payload || {}));
        }
        const safeBody = {
          deviceId: body.deviceId,
          key: body.key || (body.hapTarget && body.hapTarget.key) || body.deviceId,
          aid: body.aid || (body.hapTarget && body.hapTarget.aid) || undefined,
          kind: body.kind,
          action: body.action,
          payload: (body.payload && typeof body.payload === 'object') ? body.payload : {}
        };
        return await this._httpPostJson(`http://127.0.0.1:${p}/api/hap_dispatch`, safeBody);
      } catch (e) {
        return { ok: false, error: e.message };
      }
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
      const dpFile = path.join(this.homebridgeStoragePath || __dirname, 'mlrs_device_profiles.json');
      const loadDp = () => {
        try {
          if (fs.existsSync(dpFile)) {
            const parsed = JSON.parse(fs.readFileSync(dpFile, 'utf8'));
            return (parsed && typeof parsed === 'object') ? parsed : {};
          }
        } catch (_) {}
        return {};
      };
      const saveDp = (patch) => {
        const cur = loadDp();
        if (patch && typeof patch === 'object') {
          for (const [k, v] of Object.entries(patch)) {
            const sk = String(k || '').trim().toLowerCase();
            if (!sk) continue;
            if (v === null) delete cur[sk];
            else if (v && typeof v === 'object') cur[sk] = v;
          }
        }
        try {
          fs.writeFileSync(dpFile + '.tmp', JSON.stringify(cur, null, 2), 'utf8');
          fs.renameSync(dpFile + '.tmp', dpFile);
        } catch (_) {}
        return cur;
      };
      if (payload && payload.deviceProfiles && typeof payload.deviceProfiles === 'object') {
        const saved = saveDp(payload.deviceProfiles);
        if (!payload.hex_id && !payload.device_id && !payload._house_org) {
          return { success: true, deviceProfiles: saved };
        }
      }
      try {
        if (payload && (payload.hex_id || payload.device_id)) {
          const hubBody = Object.assign({}, payload);
          delete hubBody.deviceProfiles;
          return await this._httpPostJson(`${hubUrl}/api/remotes/studio_meta`, hubBody);
        }
        const meta = await this._httpGetJson(`${hubUrl}/api/remotes/studio_meta`);
        const dp = loadDp();
        if (meta && typeof meta === 'object') {
          meta.deviceProfiles = dp;
          return meta;
        }
        return { deviceProfiles: dp };
      } catch (e) {
        return { deviceProfiles: loadDp(), error: e.message };
      }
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
          return { surface: 'homebridge', smartHomeAvailable: true, remotes: (Array.isArray(remotes) ? remotes.filter((r) => !isHaExclusiveRemote(r, studio_meta)) : []), studio_meta, settings, about, last_seen, routing };
        }
        if (op === 'sniff') {
          const [about, last_seen] = await Promise.all([
            this._httpGetJson(`${hubUrl}/about`).catch(() => ({})),
            this._httpGetJson(`${hubUrl}/api/remotes/last_seen`).catch(() => ({}))
          ]);
          return { about, last_seen };
        }
        if (op === 'events') {
          const sinceId = Math.max(0, Number(payload.since || 0) || 0);
          const evData = await this._httpGetJson(`${hubUrl}/api/remotes/events?since=${sinceId}`).catch(() => ({ latest_event_id: 0, events: [] }));
          const hubHost = hubUrl.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
          return Object.assign({ ok: true, hub_url: hubUrl, hub_host: hubHost }, evData || {});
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
    
    this.onRequest('/remote-bindings-summary', async () => {
      const cfg = this._readPlatformConfig();
      const p = Number(cfg.twinPort) || 8588;
      const hubUrl = String(cfg.hubUrl || 'http://192.168.7.121').replace(/\/+$/, '');
      const [settings, aliasesDoc, studioMeta, remotes, routingDoc, twinStateDoc, realDevsDoc] = await Promise.all([
        this._httpGetJson(`${hubUrl}/settings`).catch(() => ({})),
        this._httpGetJson(`${hubUrl}/aliases`).catch(() => ({})),
        this._httpGetJson(`${hubUrl}/api/remotes/studio_meta`).catch(() => ({})),
        this._fetchOrHealRemotes(hubUrl, p).catch(() => []),
        this._httpGetJson(`http://127.0.0.1:${p}/api/routing`).catch(() => ({})),
        this._httpGetJson(`http://127.0.0.1:${p}/api/state`).catch(() => ({ devices: [] })),
        this._httpGetJson(`http://127.0.0.1:${p}/api/real_devices`).catch(() => ({ devices: [] }))
      ]);
      const mergedSettings = this._mergeHubAliasesIntoSettings(settings, aliasesDoc);
      return {
        ok: true,
        remote_bindings_summary: this._classifyAndSummarizeBindings({
          remotes, studioMeta, settings: mergedSettings, routingDoc, twinStateDoc, realDevsDoc, gateways: []
        })
      };
    });

    this._gwStateMem = this._gwStateMem || {};
    this._hubMetaCache = this._hubMetaCache || { about: {}, settings: {}, studioMeta: {}, aliases: {} };
    this.onRequest('/hub-overview', async () => {
      const cfg = this._readPlatformConfig();
      const p = Number(cfg.twinPort) || 8588;
      const hubUrl = String(cfg.hubUrl || 'http://192.168.7.121').replace(/\/+$/, '');

      // Local localhost calls run in parallel (fast 900ms timeout); ESP32 Hub calls run through 2-socket queue
      const [routingDoc, twinStateDoc, realDevsDoc, hubBundle] = await Promise.all([
        this._httpGetJson(`http://127.0.0.1:${p}/api/routing`, 900).catch(() => ({})),
        this._httpGetJson(`http://127.0.0.1:${p}/api/state`, 900).catch(() => ({ devices: [] })),
        this._httpGetJson(`http://127.0.0.1:${p}/api/real_devices`, 900).catch(() => ({ devices: [] })),
        (async () => {
          const [ab, st, al] = await Promise.all([
            this._httpGetJson(`${hubUrl}/about`, 1600).catch(() => null),
            this._httpGetJson(`${hubUrl}/settings`, 2200).catch(() => null),
            this._httpGetJson(`${hubUrl}/aliases`, 2200).catch(() => null)
          ]);
          const [sm, rems] = await Promise.all([
            this._httpGetJson(`${hubUrl}/api/remotes/studio_meta`, 1800).catch(() => null),
            this._fetchOrHealRemotes(hubUrl, p).catch(() => [])
          ]);
          if (ab && typeof ab === 'object' && Object.keys(ab).length) this._hubMetaCache.about = ab;
          if (st && typeof st === 'object' && Object.keys(st).length) this._hubMetaCache.settings = st;
          if (al && typeof al === 'object' && (Array.isArray(al) ? al.length : (Array.isArray(al.aliases) && al.aliases.length))) {
            this._hubMetaCache.aliases = al;
          }
          if (sm && typeof sm === 'object' && Object.keys(sm).length) this._hubMetaCache.studioMeta = sm;
          const effSettings = (st && Object.keys(st).length) ? st : (this._hubMetaCache.settings || {});
          const effAliases = (al && (Array.isArray(al) ? al.length : (Array.isArray(al.aliases) && al.aliases.length)))
            ? al
            : (this._hubMetaCache.aliases || {});
          return {
            about: ab || this._hubMetaCache.about || {},
            settings: this._mergeHubAliasesIntoSettings(effSettings, effAliases),
            aliasesDoc: effAliases,
            studioMeta: (sm && Object.keys(sm).length) ? sm : (this._hubMetaCache.studioMeta || {}),
            remotes: rems
          };
        })()
      ]);
      const { about, settings, aliasesDoc, studioMeta, remotes } = hubBundle;

      // D1: Build canonical alias lookup from ESP32 /aliases + settings.group_id_aliases + studio_meta
      const aliasLookup = {};
      const registerAlias = (name, devType, devId, gId) => {
        const clean = String(name || '').trim();
        if (!clean || !devId || !gId) return;
        const dt = String(devType || 'fut089').toLowerCase();
        aliasLookup[`${dt}:${devId}:${gId}`] = clean;
        if (!aliasLookup[`${devId}:${gId}`]) aliasLookup[`${devId}:${gId}`] = clean;
      };
      const rawAliasList = Array.isArray(aliasesDoc)
        ? aliasesDoc
        : (aliasesDoc && Array.isArray(aliasesDoc.aliases) ? aliasesDoc.aliases : []);
      const rawGateways = [];
      const seenKeys = new Set();

      for (const a of rawAliasList) {
        if (!a || typeof a !== 'object') continue;
        const devId = typeof a.device_id === 'string'
          ? (parseInt(a.device_id.replace(/^0x/i, ''), 16) || Number(a.device_id) || 0)
          : Number(a.device_id || 0);
        const gId = Number(a.group_id || 0);
        const devType = String(a.device_type || a.remote_type || 'fut089').toLowerCase();
        const nm = String(a.alias || '').trim();
        if (devId > 0 && gId > 0) {
          registerAlias(nm, devType, devId, gId);
          const k = `${devType}:${devId}:${gId}`;
          if (!seenKeys.has(k)) {
            seenKeys.add(k);
            rawGateways.push({ alias: nm, device_id: devId, device_type: devType, group_id: gId });
          }
        }
      }

      const aliases = (settings && settings.group_id_aliases && typeof settings.group_id_aliases === 'object')
        ? settings.group_id_aliases
        : {};
      for (const [aliasName, info] of Object.entries(aliases)) {
        if (Array.isArray(info) && info.length >= 3) {
          const [devType, rawId, grpId] = info;
          const devId = typeof rawId === 'string' ? (parseInt(rawId.replace(/^0x/i, ''), 16) || Number(rawId) || 0) : Number(rawId || 0);
          const gId = Number(grpId || 0);
          const dt = String(devType || 'fut089').toLowerCase();
          if (devId > 0 && gId > 0) {
            registerAlias(aliasName, dt, devId, gId);
            const k = `${dt}:${devId}:${gId}`;
            if (!seenKeys.has(k)) {
              seenKeys.add(k);
              rawGateways.push({ alias: aliasName, device_id: devId, device_type: dt, group_id: gId });
            }
          }
        }
      }

      // Fallback: inspect /gateways list if /aliases and group_id_aliases are both empty
      if (rawGateways.length === 0) {
        const gwResp = await this._httpGetJson(`${hubUrl}/gateways`, 2000).catch(() => ({}));
        const gwArr = Array.isArray(gwResp) ? gwResp : (Array.isArray(gwResp.gateways) ? gwResp.gateways : []);
        for (const g of gwArr) {
          const d = g.device || g;
          const devId = Number(d.device_id || 0);
          const gId = Number(d.group_id || 0);
          const devType = String(d.device_type || d.remote_type || 'fut089').toLowerCase();
          if (devId > 0 && gId > 0) {
            const k = `${devType}:${devId}:${gId}`;
            if (!seenKeys.has(k)) {
              seenKeys.add(k);
              const resolvedNm = aliasLookup[k] || aliasLookup[`${devId}:${gId}`] || d.alias || '';
              rawGateways.push({ alias: resolvedNm, device_id: devId, device_type: devType, group_id: gId, inlineState: g.state || null });
            }
          }
        }
      }

      // Ban "${remote.name} Z${z}" fallback: resolve canonical alias or clean "Zone N" only
      if (rawGateways.length === 0 && Array.isArray(remotes) && remotes.length > 0) {
        const master = remotes.find((r) => Number(r.device_id) === 0x125C) || remotes[0];
        const devId = Number(master.device_id || parseInt(String(master.hex_id || '0x125C').replace(/^0x/i, ''), 16) || 0x125C);
        const devType = String(master.protocol || master.remote_type || 'fut089').toLowerCase();
        const maxZ = Math.min(8, Math.max(1, Number(master.zones || 8)));
        const zNames = (master.zone_names && typeof master.zone_names === 'object') ? master.zone_names : {};
        for (let z = 1; z <= maxZ; z++) {
          const canonical = aliasLookup[`${devType}:${devId}:${z}`] || aliasLookup[`${devId}:${z}`] || zNames[String(z)] || zNames[z] || `Zone ${z}`;
          rawGateways.push({ alias: canonical, device_id: devId, device_type: devType, group_id: z });
        }
      }

      const remoteNames = (Array.isArray(remotes) ? remotes : []).map((r) => String((r && (r.name || r.alias)) || '').trim()).filter(Boolean);
      const sanitizeZoneTitle = (rawTitle, devType, devId, gId) => {
        const canon = aliasLookup[`${String(devType || 'fut089').toLowerCase()}:${devId}:${gId}`] || aliasLookup[`${devId}:${gId}`];
        const s = String(rawTitle || '').trim();
        const looksLikeRemoteZ = !s || /remote\s*[-·]?\s*z(?:one)?\s*\d+/i.test(s) || remoteNames.some((rn) => {
          const esc = rn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          return new RegExp('^' + esc + '\\s*[-·]?\\s*z(?:one)?\\s*\\d+$', 'i').test(s);
        });
        if (canon) return canon;
        if (looksLikeRemoteZ) return `Zone ${gId}`;
        return s;
      };

      const gateways = new Array(rawGateways.length);
      let gwCursor = 0;
      const gwWorker = async () => {
        while (gwCursor < rawGateways.length) {
          const idx = gwCursor++;
          const item = rawGateways[idx];
          const hx = '0x' + Number(item.device_id).toString(16).toUpperCase().padStart(4, '0');
          const cacheKey = `${item.device_id}:${item.group_id}`;
          let st = item.inlineState;
          if (!st) {
            const fetched = await this._httpGetJson(`${hubUrl}/gateways/${hx}/${encodeURIComponent(item.device_type)}/${item.group_id}`, 1200).catch(() => null);
            if (fetched && typeof fetched === 'object' && Object.keys(fetched).length) {
              this._gwStateMem[cacheKey] = fetched;
              st = fetched;
            } else {
              st = this._gwStateMem[cacheKey] || { state: 'ON', level: 80, color_mode: 'color_temp', bulb_mode: 'white', color_temp: 250 };
            }
          } else {
            this._gwStateMem[cacheKey] = st;
          }
          gateways[idx] = {
            device: {
              alias: sanitizeZoneTitle(item.alias, item.device_type, item.device_id, item.group_id),
              device_id: item.device_id,
              device_type: item.device_type,
              group_id: item.group_id
            },
            state: (st && typeof st === 'object') ? st : {}
          };
        }
      };
      await Promise.all([gwWorker(), gwWorker()]);

      gateways.sort((a, b) => (a.device.device_id - b.device.device_id) || (a.device.group_id - b.device.group_id));

      
      const smObj = (studioMeta && typeof studioMeta === 'object') ? studioMeta : {};
      if (!smObj._house_org || typeof smObj._house_org !== 'object') smObj._house_org = {};
      const existCgs = Array.isArray(smObj._house_org.custom_groups) ? smObj._house_org.custom_groups.slice() : [];
      const existNames = new Set(existCgs.map((g) => String((g && g.name) || '').trim().toLowerCase()));
      const sortedGws = (Array.isArray(gateways) ? gateways : []).slice().sort((a, b) => {
        const da = (a && a.device) || {}, db = (b && b.device) || {};
        return (Number(da.device_id || 0) - Number(db.device_id || 0)) || (Number(da.group_id || 0) - Number(db.group_id || 0));
      });
      const allMks = [], indoorMks = [];
      const outRe = /fence|garden|outdoor|patio|yard|deck|garage|balcony|gate|pool/i;
      for (const g of sortedGws) {
        const d = (g && g.device) || {};
        const did = Number(d.device_id || 0), gid = Number(d.group_id || 0);
        const rt = String(d.device_type || d.remote_type || 'fut089').toLowerCase();
        if (did > 0 && gid > 0) {
          const mk = `${rt}:${did}:${gid}`;
          allMks.push(mk);
          if (!outRe.test(String(d.alias || ''))) indoorMks.push(mk);
        }
      }
      const autoPre = [];
      if (indoorMks.length >= 2 && !existNames.has('indoor lights')) {
        autoPre.push({ id: 'sync_indoor_lights', name: 'Indoor Lights', icon: '🏠', member_keys: indoorMks });
      }
      if (allMks.length >= 2 && !existNames.has('all lights')) {
        autoPre.push({ id: 'sync_all_lights', name: 'All Lights', icon: '✨', member_keys: allMks });
      }
      if (autoPre.length) smObj._house_org.custom_groups = autoPre.concat(existCgs);

      const remote_bindings_summary = this._classifyAndSummarizeBindings({
        remotes, studioMeta, settings, routingDoc, twinStateDoc, realDevsDoc, gateways
      });
      const classifyHbVendor = (blob) => {
        const s = String(blob || '');
        if (/wiz/i.test(s)) return { vendor_id: 'wiz', vendor: 'WiZ', vendor_rgb: '13, 148, 136' };
        if (/tuya|smartlife/i.test(s)) return { vendor_id: 'tuya', vendor: 'Tuya', vendor_rgb: '234, 88, 12' };
        if (/hue|philips|signify|zigbee|deconz|z2m/i.test(s)) return { vendor_id: 'zigbee', vendor: 'Zigbee/Hue', vendor_rgb: '217, 119, 6' };
        if (/wled/i.test(s)) return { vendor_id: 'wled', vendor: 'WLED', vendor_rgb: '217, 70, 239' };
        if (/matter|thread/i.test(s)) return { vendor_id: 'matter', vendor: 'Matter', vendor_rgb: '124, 58, 237' };
        if (/lifx/i.test(s)) return { vendor_id: 'lifx', vendor: 'LIFX', vendor_rgb: '16, 185, 129' };
        if (/shelly/i.test(s)) return { vendor_id: 'shelly', vendor: 'Shelly', vendor_rgb: '37, 99, 235' };
        return { vendor_id: 'homekit', vendor: 'HomeKit', vendor_rgb: '99, 102, 241' };
      };
      const rawRealList = Array.isArray(realDevsDoc && realDevsDoc.devices) ? realDevsDoc.devices : (Array.isArray(realDevsDoc) ? realDevsDoc : []);
      const external_lights = rawRealList
        .filter((d) => {
          if (!d) return false;
          const stype = String(d.serviceType || d.type || d.kind || d.domain || '').toLowerCase();
          const nm = String(d.serviceName || d.name || '');
          const mfg = String(d.manufacturer || d.plugin || '');
          if (!/light|bulb|lamp/i.test(stype + ' ' + nm)) return false;
          if (/milight|miboxer/i.test(mfg + ' ' + nm) || nm === 'Indoor Lights' || nm === 'All Lights') return false;
          return true;
        })
        .map((d) => {
          const idKey = String(d.uniqueId || d.key || (d.aid ? (d.aid + ':' + (d.iid || 1)) : (d.id || d.serviceName || d.name)));
          const v = classifyHbVendor((d.manufacturer || '') + ' ' + (d.model || '') + ' ' + (d.plugin || '') + ' ' + (d.serviceName || d.name || ''));
          const vals = d.values || d.characteristics || d.state || {};
          const isOn = Boolean(vals.On === true || vals.on === true || vals.On === 1 || vals.active === true || String(vals.state || '').toUpperCase() === 'ON');
          const bri = vals.Brightness != null ? Number(vals.Brightness) : (vals.level != null ? Number(vals.level) : (isOn ? 100 : 0));
          const hasHue = vals.Hue != null || vals.hue != null;
          return {
            member_key: 'hap:' + idKey,
            hap_id: idKey,
            aid: d.aid,
            iid: d.iid,
            name: String(d.serviceName || d.name || idKey),
            vendor_id: v.vendor_id,
            vendor: v.vendor,
            vendor_rgb: v.vendor_rgb,
            raw_target: d,
            state: {
              state: isOn ? 'ON' : 'OFF',
              level: isOn ? Math.max(1, Math.min(100, Math.round(bri))) : 0,
              color_mode: hasHue ? 'rgb' : 'color_temp',
              bulb_mode: hasHue ? 'color' : 'white',
              hue: Number(vals.Hue ?? vals.hue ?? 30),
              saturation: Number(vals.Saturation ?? vals.saturation ?? 80),
              color_temp: Number(vals.ColorTemperature ?? vals.color_temp ?? 250)
            }
          };
        });
      return {
        hub_url: hubUrl,
        external_lights,
        about: about || {},
        settings: settings || {},
        studio_meta: studioMeta || {},
        remotes: Array.isArray(remotes) ? remotes.filter((r) => !isHaExclusiveRemote(r, studioMeta)) : [],
        gateways,
        remote_bindings_summary
      };
    });

    this.onRequest('/hub-gateway-cmd', async (payload) => {
      const cfg = this._readPlatformConfig();
      const hubUrl = String(cfg.hubUrl || 'http://192.168.7.121').replace(/\/+$/, '');
      const devId = Number((payload && payload.device_id) || 0);
      const devType = String((payload && (payload.remote_type || payload.device_type)) || 'fut089');
      const grpId = Number((payload && payload.group_id) ?? 1);
      const cmd = Object.assign({}, (payload && payload.command) || {});
      if (cmd.status && !cmd.state) cmd.state = cmd.status;
      if (cmd.state && !cmd.status) cmd.status = cmd.state;
      const hx = '0x' + devId.toString(16).toUpperCase().padStart(4, '0');
      const targetUrl = `${hubUrl}/gateways/${hx}/${encodeURIComponent(devType)}/${grpId}`;
      try {
        return await this._httpMethodJson('PUT', targetUrl, cmd);
      } catch (_) {
        return await this._httpPostJson(targetUrl, cmd).catch((e) => ({ error: e.message }));
      }
    });


    this._grpSeqMap = {};
    this._rfChain = Promise.resolve();
    const buildHbZoneSteps = (rawCmd, wasOn, wasRgb) => {
      const p = Object.assign({}, rawCmd || {});
      if (p.status && !p.state) p.state = p.status;
      delete p.status;
      if (String(p.state || '').toUpperCase() === 'OFF') return [{ payload: { state: 'OFF' }, waitMs: 0 }];
      if (p.command === 'set_white' || p.color_temp !== undefined) {
        const ct = p.color_temp;
        const steps = [];
        const needWhite = Boolean(wasRgb) || ct === undefined;
        if (needWhite) {
          const w = { command: 'set_white' };
          if (!wasOn) w.state = 'ON';
          if (p.level !== undefined) w.level = p.level;
          steps.push({ payload: w, waitMs: ct !== undefined ? 145 : 0 });
          wasOn = true;
        }
        if (ct !== undefined) {
          const ctVal = Math.max(153, Math.min(370, Math.round(Number(ct) || 250)));
          const c = { color_temp: ctVal };
          if (!wasOn) c.state = 'ON';
          if (p.level !== undefined && !needWhite) c.level = p.level;
          steps.push({ payload: c, waitMs: 0 });
        }
        return steps;
      }
      if (p.hue !== undefined && p.saturation !== undefined) {
        const hs = { hue: ((Math.round(Number(p.hue) || 0) % 360) + 360) % 360, saturation: Math.max(0, Math.min(100, Math.round(Number(p.saturation) || 0))) };
        if (!wasOn) hs.state = 'ON';
        if (p.level !== undefined) hs.level = p.level;
        return [{ payload: hs, waitMs: 0 }];
      }
      if (p.level !== undefined && wasOn && String(p.state || '').toUpperCase() === 'ON' && Object.keys(p).length === 2) {
        return [{ payload: { level: p.level }, waitMs: 0 }];
      }
      return [{ payload: p, waitMs: 0 }];
    };

    this.onRequest('/hub-group-cmd', async (payload) => {
      const cfg = this._readPlatformConfig();
      const hubUrl = String(cfg.hubUrl || 'http://192.168.7.121').replace(/\/+$/, '');
      const targets = Array.isArray(payload && payload.targets) ? payload.targets : [];
      const broadcastDevs = Array.isArray(payload && payload.broadcast_devices) ? payload.broadcast_devices : [];
      const cmd = Object.assign({}, (payload && payload.command) || {});
      const sig = targets.map((t) => `${t.device_id}:${t.group_id}`).join(',');
      const mySeq = (this._grpSeqMap[sig] || 0) + 1;
      this._grpSeqMap[sig] = mySeq;

      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const putZone = async (devId, devType, grpId, bodyObj) => {
        const hx = '0x' + Number(devId || 0).toString(16).toUpperCase().padStart(4, '0');
        const u = `${hubUrl}/gateways/${hx}/${encodeURIComponent(devType || 'fut089')}/${grpId}`;
        try { await this._httpMethodJson('PUT', u, bodyObj); return true; }
        catch (_) { try { await this._httpPostJson(u, bodyObj); return true; } catch (__) { return false; } }
      };

      const runTask = async () => {
        if (this._grpSeqMap[sig] !== mySeq) return { ok: true, coalesced: true };

        for (const bd of broadcastDevs) {
          if (this._grpSeqMap[sig] !== mySeq) break;
          const steps = buildHbZoneSteps(cmd, !bd.any_off, Boolean(bd.any_rgb));
          for (const st of steps) {
            await putZone(bd.device_id, bd.device_type, 0, st.payload);
            if (st.waitMs > 0) await sleep(st.waitMs);
          }
          await sleep(35);
        }

        const isCct = cmd.command === 'set_white' || cmd.color_temp !== undefined;
        const results = [];
        if (isCct) {
          const ct = cmd.color_temp;
          const rgbTargets = targets.filter((t) => Boolean(t.was_rgb ?? true) || ct === undefined);
          for (let i = 0; i < rgbTargets.length; i++) {
            if (this._grpSeqMap[sig] !== mySeq) break;
            const t = rgbTargets[i];
            const w = { command: 'set_white' };
            if (!t.was_on) w.state = 'ON';
            if (cmd.level !== undefined) w.level = cmd.level;
            await putZone(t.device_id, t.device_type, t.group_id, w);
            if (i < rgbTargets.length - 1) await sleep(35);
          }
          if (ct !== undefined && this._grpSeqMap[sig] === mySeq) {
            if (rgbTargets.length) await sleep(135);
            const ctVal = Math.max(153, Math.min(370, Math.round(Number(ct) || 250)));
            for (let i = 0; i < targets.length; i++) {
              if (this._grpSeqMap[sig] !== mySeq) break;
              const t = targets[i];
              const c = { color_temp: ctVal };
              if (!(t.was_on || t.was_rgb)) c.state = 'ON';
              const ok = await putZone(t.device_id, t.device_type, t.group_id, c);
              results.push({ key: `${t.device_id}:${t.group_id}`, ok });
              if (i < targets.length - 1) await sleep(35);
            }
          }
          return { ok: true, results };
        }

        for (let i = 0; i < targets.length; i++) {
          if (this._grpSeqMap[sig] !== mySeq) break;
          const t = targets[i];
          let ok = true;
          for (const st of buildHbZoneSteps(cmd, Boolean(t.was_on), Boolean(t.was_rgb ?? true))) {
            ok = (await putZone(t.device_id, t.device_type, t.group_id, st.payload)) && ok;
            if (st.waitMs > 0) await sleep(st.waitMs);
          }
          results.push({ key: `${t.device_id}:${t.group_id}`, ok });
          if (i < targets.length - 1) await sleep(35);
        }
        return { ok: true, results };
      };

      const p = this._rfChain.then(runTask, runTask);
      this._rfChain = p.catch(() => {});
      return await p;
    });


    this.onRequest('/save-custom-groups', async (payload) => {
      const cfg = this._readPlatformConfig();
      const hubUrl = String(cfg.hubUrl || 'http://192.168.7.121').replace(/\/+$/, '');
      const cgroups = Array.isArray(payload && payload.custom_groups) ? payload.custom_groups : [];
      let curMeta = {};
      try { curMeta = await this._httpGetJson(`${hubUrl}/api/remotes/studio_meta`, 1600) || {}; } catch (_) { curMeta = {}; }
      const house = (curMeta && typeof curMeta._house_org === 'object' && curMeta._house_org) ? curMeta._house_org : {};
      house.custom_groups = cgroups;
      if (this._hubMetaCache && this._hubMetaCache.studioMeta) {
        this._hubMetaCache.studioMeta._house_org = house;
      }
      const res = await this._httpPostJson(`${hubUrl}/api/remotes/studio_meta`, { _house_org: house });
      // Notify Homebridge runtime over raw local MQTT TCP packet (zero external npm deps!) so HomeKit/Alexa updates immediately
      try {
        const net = require('net');
        const mqttHost = String(cfg.mqttHost || '127.0.0.1');
        const mqttPort = Number(cfg.mqttPort) || 1883;
        const sock = net.createConnection({ host: mqttHost, port: mqttPort, timeout: 800 }, () => {
          const cid = Buffer.from('mlrsui' + (Date.now() % 9999));
          const vh = Buffer.from([0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, 0x04, 0x02, 0x00, 0x1e]);
          const cp = Buffer.concat([vh, Buffer.from([0x00, cid.length]), cid]);
          const connPkt = Buffer.concat([Buffer.from([0x10, cp.length]), cp]);
          const top = Buffer.from('milight/studio/groups_sync');
          const msg = Buffer.from(JSON.stringify({ ts: Date.now() }));
          const pp = Buffer.concat([Buffer.from([0x00, top.length]), top, msg]);
          const pubPkt = Buffer.concat([Buffer.from([0x30, pp.length]), pp, Buffer.from([0xe0, 0x00])]);
          sock.write(connPkt);
          setTimeout(() => { try { sock.end(pubPkt); } catch (_) {} }, 35);
        });
        sock.on('error', () => {});
      } catch (_) {}
      return res;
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

    
    // [MLRS_HB_CSP_TWIN_PROXY_V1] Full CSP-safe 3D Proxy (Inlines <script src> for script-src 'unsafe-inline' + proxies API/GLB if connect-src is 'self'!)
    const _twinBundleCache = new Map();

    const _httpGetBuf = (urlStr, timeoutMs = 8000) => new Promise((resolve, reject) => {
      const httpMod = require('http');
      const req = httpMod.get(urlStr, { timeout: timeoutMs }, (res) => {
        if (res.statusCode && res.statusCode >= 400) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode} from ${urlStr}`));
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
      });
      req.on('timeout', () => req.destroy(new Error(`Timeout (${timeoutMs}ms) on ${urlStr}`)));
      req.on('error', (err) => reject(err));
    });

    // Proxy API GET/POST & chunked binary GLB requests (safe under 64KB IPC limit & never returns HTML for .glb!)
    const _binAssetCache = new Map();
    const _findDiskModel = (port, cleanName) => {
      const fsMod = require('fs');
      const pathMod = require('path');
      const candidates = [
        pathMod.resolve(__dirname, '..', 'smart-twin', 'models', cleanName),
        '/var/lib/homebridge/custom-plugins/homebridge-milight-studio/smart-twin/models/' + cleanName,
        '/home/orangepi/homebridge-stack/plugins/homebridge-alexa-local/src/showcase/models/' + cleanName,
        '/var/lib/homebridge/node_modules/homebridge-gsh/dist/models/' + cleanName,
        '/var/lib/homebridge/node_modules/homebridge-gsh/models/' + cleanName
      ];
      for (const p of candidates) {
        try {
          if (fsMod.existsSync(p)) {
            const b = fsMod.readFileSync(p);
            // Verify valid GLB ('glTF' magic 0x46546C67) or JSON manifest, never HTML!
            if (cleanName.endsWith('.glb') && (b.length < 12 || b.length > 950000 || b.toString('utf8', 0, 4) !== 'glTF')) continue;
            return b;
          }
        } catch (_) {}
      }
      return null;
    };

    // [MLRS_HUB_PROXY_V1] Same-origin authenticated Hub proxy inside Homebridge Config UI X
    this.onRequest('/hub-proxy', async (payload) => {
      const cfg = this._readPlatformConfig();
      const hubBase = String(cfg.hubUrl || 'http://192.168.7.121').replace(/\/+$/, '');
      const rawPath = String((payload && payload.path) || '/about');
      const cleanNoLead = rawPath.replace(/^\/+/, '');
      const pathOnly = cleanNoLead.split('?')[0];
      const allowed = ['aliases', 'settings', 'gateways', 'transitions', 'about', 'api/remotes', 'api/backup', 'studio/'];
      const okPath = Boolean(cleanNoLead) && !cleanNoLead.includes('..') && !cleanNoLead.includes('\\') && allowed.some((p) => p.endsWith('/') ? pathOnly.startsWith(p) : (pathOnly === p || pathOnly.startsWith(p + '/')));
      if (!okPath) return { ok: false, status: 403, error: 'hub_proxy_path_denied' };
      const method = String((payload && payload.method) || 'GET').toUpperCase();
      let targetUrl;
      try { targetUrl = new URL(hubBase + '/' + cleanNoLead); } catch (_) { return { ok: false, status: 400, error: 'invalid_hub_url' }; }
      const bodyStr = (payload && payload.body !== undefined) ? (typeof payload.body === 'string' ? payload.body : JSON.stringify(payload.body)) : '';
      return new Promise((resolve) => {
        const opts = {
          hostname: targetUrl.hostname,
          port: Number(targetUrl.port || 80),
          path: targetUrl.pathname + targetUrl.search,
          method,
          timeout: 6000,
          headers: Object.assign(
            { Connection: 'close' },
            bodyStr ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bodyStr) } : {}
          )
        };
        const req = http.request(opts, (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const buf = Buffer.concat(chunks);
            const cType = String((res.headers && res.headers['content-type']) || 'application/json');
            resolve({ ok: (res.statusCode || 200) < 400, status: res.statusCode || 200, contentType: cType, data: buf.toString('utf8') });
          });
        });
        req.on('timeout', () => { req.destroy(); resolve({ ok: false, status: 504, error: 'timeout' }); });
        req.on('error', (e) => resolve({ ok: false, status: 502, error: String(e && e.message ? e.message : e) }));
        if (bodyStr) req.write(bodyStr);
        req.end();
      });
    });

    this.onRequest('/twin3d_subreq', async (payload) => {
      const httpMod = require('http');
      const pathMod = require('path');
      const port = Number((payload && payload.port) || 8588);
      const reqPath = String((payload && payload.path) || '/');
      const method = String((payload && payload.method) || 'GET').toUpperCase();
      const bodyStr = (payload && payload.body) ? String(payload.body) : null;
      const isBinary = Boolean(payload && payload.binary);
      const offset = Number((payload && payload.offset) || 0);
      const chunkMax = 44000; // 44KB base64 safely stays under Homebridge 64KB IPC frame limit!
      const cleanPath = reqPath.split('?')[0];
      const cacheKey = `${port}:${cleanPath}`;

      if (isBinary && offset > 0 && _binAssetCache.has(cacheKey)) {
        const b64Full = _binAssetCache.get(cacheKey);
        const slice = b64Full.slice(offset, offset + chunkMax);
        const done = (offset + slice.length) >= b64Full.length;
        if (done) _binAssetCache.delete(cacheKey);
        return { ok: true, status: 200, contentType: 'model/gltf-binary', chunk: slice, nextOffset: offset + slice.length, done };
      }

      // Fast disk lookup for /models/* (.glb / manifest.json) so we never trigger HTML SPA fallback!
      if (method === 'GET' && cleanPath.includes('/models/')) {
        const baseName = pathMod.basename(cleanPath);
        const diskBuf = _findDiskModel(port, baseName);
        if (diskBuf) {
          if (!isBinary) {
            return { ok: true, status: 200, contentType: 'application/json', data: diskBuf.toString('utf8'), done: true };
          }
          const b64Full = diskBuf.toString('base64');
          const slice = b64Full.slice(0, chunkMax);
          const done = slice.length >= b64Full.length;
          if (!done) _binAssetCache.set(cacheKey, b64Full);
          return { ok: true, status: 200, contentType: 'model/gltf-binary', chunk: slice, nextOffset: slice.length, done };
        }
      }

      return new Promise((resolve) => {
        const opts = {
          hostname: '127.0.0.1',
          port,
          path: reqPath.startsWith('/') ? reqPath : ('/' + reqPath),
          method,
          timeout: 6000,
          headers: bodyStr ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bodyStr) } : {}
        };
        const req = httpMod.request(opts, (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const buf = Buffer.concat(chunks);
            const cType = String((res.headers && res.headers['content-type']) || 'application/octet-stream');
            // Guard: if a .glb request returned text/html (<!doctype html>), return clean 404 so GLTFLoader doesn't hang parsing HTML!
            if (cleanPath.endsWith('.glb') && (cType.includes('text/html') || buf.length > 950000 || buf.toString('utf8', 0, 4) !== 'glTF')) {
              return resolve({ ok: false, status: 404, error: 'GLB not found (HTML fallback suppressed)', done: true });
            }
            if (isBinary) {
              const b64Full = buf.toString('base64');
              const slice = b64Full.slice(0, chunkMax);
              const done = slice.length >= b64Full.length;
              if (!done) _binAssetCache.set(cacheKey, b64Full);
              return resolve({ ok: (res.statusCode || 200) < 400, status: res.statusCode || 200, contentType: cType, chunk: slice, nextOffset: slice.length, done });
            }
            resolve({
              ok: (res.statusCode || 200) < 400,
              status: res.statusCode || 200,
              contentType: cType,
              data: buf.toString('utf8'),
              done: true
            });
          });
        });
        req.on('timeout', () => { req.destroy(); resolve({ ok: false, status: 504, error: 'timeout', done: true }); });
        req.on('error', (e) => resolve({ ok: false, status: 502, error: String(e && e.message ? e.message : e), done: true }));
        if (bodyStr) req.write(bodyStr);
        req.end();
      });
    });

    this.onRequest('/twin3d_proxy', async (payload) => {
      const port = Number((payload && payload.port) || 8588);
      const labels = String((payload && payload.labels) || 'smart');
      const pubHost = String((payload && payload.publicHost) || '192.168.6.196').replace(/[^a-zA-Z0-9.\-]/g, '') || '192.168.6.196';
      const offset = Number((payload && payload.offset) || 0);
      const chunkSize = 48000;
      const token = String((payload && payload.token) || `${port}:${labels}`);

      if (offset > 0 && _twinBundleCache.has(token)) {
        const full = _twinBundleCache.get(token);
        const slice = full.slice(offset, offset + chunkSize);
        const done = (offset + slice.length) >= full.length;
        if (done) _twinBundleCache.delete(token);
        return { ok: true, port, chunk: slice, total: full.length, nextOffset: offset + slice.length, done };
      }

      const qStr = `?embed=1&platform=hb&labels=${encodeURIComponent(labels)}`;
      const localOrigin = `http://127.0.0.1:${port}`;
      const publicOrigin = `http://${pubHost}:${port}`;

      try {
        let html = (await _httpGetBuf(`${localOrigin}/${qStr}`, 9000)).toString('utf8');

        // Inline external <script src="..."> tags so Config-UI CSP `script-src 'self' 'unsafe-inline'` allows THREE.js, GLTFLoader & Catalog!
        const scriptTagRe = /<script\b([^>]*?)\bsrc=["']([^"']+)["']([^>]*)>\s*<\/script>/gi;
        const matches = Array.from(html.matchAll(scriptTagRe));
        for (const m of matches) {
          const fullTag = m[0];
          let srcUrl = m[2];
          if (srcUrl.startsWith('http://') || srcUrl.startsWith('https://')) {
            try {
              const u = new URL(srcUrl);
              srcUrl = u.pathname + u.search;
            } catch (_) {}
          }
          const fetchUrl = srcUrl.startsWith('/') ? `${localOrigin}${srcUrl}` : `${localOrigin}/${srcUrl}`;
          try {
            let jsCode = null;
            if (port === 8588) {
              const cleanRel = srcUrl.split('?')[0].replace(/^\/+/, '');
              const diskCandidate = require('path').resolve(__dirname, '..', 'smart-twin', cleanRel);
              if (require('fs').existsSync(diskCandidate)) {
                jsCode = require('fs').readFileSync(diskCandidate, 'utf8');
              }
            }
            if (jsCode === null) {
              jsCode = (await _httpGetBuf(fetchUrl, 9000)).toString('utf8');
            }
            // Escape any literal </script inside minified JS strings so HTML parser never closes <script> early!
            jsCode = jsCode.replace(/<\/script/gi, '<\\/script');
            html = html.replace(fullTag, () => `<script>/* inlined ${srcUrl} */\n${jsCode}\n</script>`);
          } catch (eJs) {
            console.warn('[twin3d_proxy] Could not inline script', fetchUrl, eJs.message);
          }
        }

        // Inject CSP-immune postMessage bridge for fetch(), XMLHttpRequest (GLTFLoader .glb models!), and SSE fallback polling!
        const shimDiskCode = require('fs').readFileSync(require('path').resolve(__dirname, 'twin_bridge_shim.js'), 'utf8');
        const bootJson = JSON.stringify({ port, publicOrigin, qStr });
        const bridgeShim = '<script>window.__HB_TWIN_BOOT__=' + bootJson + ';\n' + shimDiskCode + '\n<' + '/script>';

                html = html.replace(/function\s+initTwin3dMeshyProps\s*\(\s*\)\s*\{/g, 'function initTwin3dMeshyProps() { if (window.__TWIN_EMBED_FAST__) return;');
        if (html.includes('<head>')) {
          html = html.replace('<head>', '<head>' + bridgeShim);
        } else {
          html = bridgeShim + html;
        }

        const slice = html.slice(0, chunkSize);
        const done = slice.length >= html.length;
        if (!done) _twinBundleCache.set(token, html);
        return { ok: true, port, chunk: slice, total: html.length, nextOffset: slice.length, done };
      } catch (err) {
        return { ok: false, port, error: String(err && err.message ? err.message : err) };
      }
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

  _mergeHubAliasesIntoSettings(settings, aliasesDoc) {
    const out = Object.assign({}, (settings && typeof settings === 'object') ? settings : {});
    const merged = Object.assign({}, (out.group_id_aliases && typeof out.group_id_aliases === 'object') ? out.group_id_aliases : {});
    const list = Array.isArray(aliasesDoc)
      ? aliasesDoc
      : (aliasesDoc && Array.isArray(aliasesDoc.aliases) ? aliasesDoc.aliases : []);
    for (const a of list) {
      if (!a || typeof a !== 'object') continue;
      const nm = String(a.alias || '').trim();
      const devId = typeof a.device_id === 'string'
        ? (parseInt(a.device_id.replace(/^0x/i, ''), 16) || Number(a.device_id) || 0)
        : Number(a.device_id || 0);
      const gId = Number(a.group_id || 0);
      const dt = String(a.device_type || a.remote_type || 'fut089').toLowerCase();
      if (nm && devId > 0 && gId > 0) {
        merged[nm] = [dt, devId, gId];
      }
    }
    out.group_id_aliases = merged;
    return out;
  }

  _classifyAndSummarizeBindings({ remotes, studioMeta, settings, routingDoc, twinStateDoc, realDevsDoc, gateways }) {
    const meta = (studioMeta && typeof studioMeta === 'object') ? studioMeta : {};
    const metaUp = {};
    for (const [k, v] of Object.entries(meta)) if (v && typeof v === 'object') metaUp[String(k).toUpperCase()] = v;

    const bridges = (settings && Array.isArray(settings.zone_bridges)) ? settings.zone_bridges : [];
    const routing = (routingDoc && routingDoc.routing) ? routingDoc.routing : (routingDoc || {});
    const realRules = Array.isArray(routing.realRules) ? routing.realRules : [];

    const twinList = Array.isArray(twinStateDoc && twinStateDoc.devices) ? twinStateDoc.devices : [];
    const twinById = new Map();
    for (const td of twinList) { if (td && td.id) twinById.set(String(td.id), td); }

    const realList = Array.isArray(realDevsDoc) ? realDevsDoc : (Array.isArray(realDevsDoc && realDevsDoc.devices) ? realDevsDoc.devices : []);
    const realByKey = new Map();
    for (const rd of realList) {
      if (!rd) continue;
      if (rd.key) realByKey.set(String(rd.key), rd);
      if (rd.aid !== undefined) realByKey.set(String(rd.aid), rd);
    }

    const fmtTwinDev = (tid, zoneNum) => {
      const td = twinById.get(tid) || {};
      const cleanName = String(td.name || tid).replace(/^\[Virtual\]\s*/i, '').replace(/^Z\d+\s+/i, '').trim();
      const k = String(td.kind || tid).toLowerCase();
      let active = false, status = 'Off';
      if (k.includes('curtain') || k.includes('blind') || k.includes('garage') || k.includes('gate')) {
        const pos = Number(td.position ?? (td.open ? 100 : 0));
        active = Boolean(td.open || pos > 3);
        status = active ? (pos >= 98 ? 'Open' : `${pos}%`) : 'Shut';
      } else if (k.includes('ac') || k.includes('radiator') || k.includes('thermostat') || k.includes('heat')) {
        const mode = String(td.hvacMode || td.mode || '').toLowerCase();
        active = Boolean(td.active) && mode !== 'off';
        const temp = td.targetTemp ?? td.temp;
        status = active ? (temp ? `${temp}°C` : 'On') : 'Off';
      } else if (k.includes('fan')) {
        const spd = Number(td.speed ?? 0);
        active = Boolean(td.active || spd > 0);
        status = active ? (spd ? `${spd}%` : 'On') : 'Off';
      } else if (k.includes('sprinkler') || k.includes('valve')) {
        const flw = Number(td.flowPct ?? 0);
        active = Boolean(td.active || flw > 0);
        status = active ? (flw ? `${flw}%` : 'On') : 'Off';
      } else if (tid === 'scene_mode') {
        const sc = String(td.scene || 'day');
        active = sc !== 'day';
        status = sc.charAt(0).toUpperCase() + sc.slice(1);
      } else {
        const bri = Number(td.bri ?? td.brightness ?? 100);
        active = Boolean(td.on ?? td.active);
        status = active ? `${bri}%` : 'Off';
      }
      return { id: tid, name: cleanName, kind: k, active, status, zone: zoneNum || td.zone || 1, source: 'twin_3d' };
    };

    const fmtRealRule = (ru) => {
      const spec = ru.ruleSpec || ru.smartBind || {};
      const hap = ru.hapTarget || spec.hapTarget || {};
      const key = String(hap.key || spec.targetKey || hap.aid || '');
      const live = realByKey.get(key) || realByKey.get(String(hap.aid || '')) || {};
      const name = String(spec.deviceName || hap.name || live.name || ru.name || 'Device').replace(/^\[(ASH|GSH|Virtual|HB)\]\s*/i, '').trim();
      const kind = String(spec.kind || hap.kind || live.kind || 'switch').toLowerCase();
      let active = Boolean(live.on ?? live.active ?? (Number(live.position || 0) > 3) ?? true);
      let status = '';
      if (live.position !== undefined && live.position !== null) {
        active = Number(live.position) > 3;
        status = active ? `${Math.round(Number(live.position))}%` : 'Closed';
      } else if (live.targetTemp !== undefined && live.targetTemp !== null) {
        status = `${live.targetTemp}°C`;
      } else if (live.speed !== undefined && live.speed !== null) {
        active = Number(live.speed) > 0;
        status = active ? `${Math.round(Number(live.speed))}%` : 'Off';
      } else if (live.brightness !== undefined && live.brightness !== null && live.on) {
        status = `${Math.round(Number(live.brightness))}%`;
      } else if (live.on !== undefined) {
        active = Boolean(live.on);
        status = active ? 'On' : 'Off';
      }
      return { id: key || name, name, kind, active, status, zone: Number(ru.zone || 1), source: hap.isAlexaInbound ? 'alexa_hap' : 'homekit' };
    };

    const SHOWCASE_TARGETS = {
      '0X3DB8': ['z1_curtains', 'z2_blinds', 'z3_ac', 'z4_fan', 'z5_radiator', 'z8_sprinklers', 'z7_gate', 'z6_garage'],
      '0X3DB0': ['z4_fan', 'z1_curtains', 'z2_blinds', 'z3_ac', 'z5_radiator', 'z0_driveway', 'z6_garage', 'z7_gate', 'z8_sprinklers'],
      '0X3DB4': ['z4_fan', 'z1_curtains', 'z2_blinds', 'z3_ac']
    };

    const isVirtualHex = (hxUp, rObj, mObj) => {
      if (!hxUp) return false;
      const pfx = String((rObj && (rObj.topic_prefix || rObj.prefix)) || '').toLowerCase();
      const gest = (rObj && rObj.gestures) || {};
      const fVirt = Boolean((rObj && rObj.facia && rObj.facia.virtual_only) || (mObj && mObj.facia && mObj.facia.virtual_only));
      if (Boolean(rObj && (rObj.is_virtual || rObj.virtual_only)) || Boolean(mObj && (mObj.is_virtual || mObj.virtual_only)) || fVirt) return true;
      if (hxUp.startsWith('0X3DB') || hxUp.startsWith('0X4B') || pfx.includes('virt_') || pfx.includes('showcase_')) return true;
      if (Boolean(gest.double || gest.triple)) return true;
      return false;
    };

    const remByHex = new Map();
    const gws = Array.isArray(gateways) ? gateways : [];
    for (const r of (Array.isArray(remotes) ? remotes : [])) {
      const devId = Number(r.device_id || r.id || parseInt(String(r.hex_id || r.hex || '0').replace(/^0x/i, ''), 16) || 0);
      if (!devId) continue;
      const hxUp = '0X' + devId.toString(16).toUpperCase().padStart(4, '0');
      remByHex.set(hxUp, { r, devId, m: metaUp[hxUp] || {} });
    }

    const summary = {};
    for (const [hxUp, info] of remByHex.entries()) {
      const { r, devId, m } = info;
      const hxDisp = '0x' + hxUp.slice(2);
      const modName = String(r.visual_model || r.model || 'FUT089');
      const effFacia = (r.facia && r.facia.enabled !== false) ? r.facia : ((m.facia && m.facia.enabled !== false) ? m.facia : null);
      const hasCustModel = modName.toUpperCase().startsWith('CUST_') || Boolean(effFacia);
      const linkedHxRaw = String(m.linked_hex_id || r.linked_hex_id || '').trim();
      const linkedHxUp = linkedHxRaw ? ('0X' + linkedHxRaw.replace(/^0x/i, '').toUpperCase().padStart(4, '0')) : '';
      const linkedEntry = linkedHxUp ? remByHex.get(linkedHxUp) : null;
      const selfVirt = isVirtualHex(hxUp, r, m);
      const linkedIsReal = Boolean(linkedHxUp && (!linkedEntry || !isVirtualHex(linkedHxUp, linkedEntry.r, linkedEntry.m)) && !linkedHxUp.startsWith('0X4B') && !linkedHxUp.startsWith('0X3DB'));

      const pairedCnt = gws.filter((g) => g && g.device && Number(g.device.device_id) === devId).length;
      const bTgt = bridges.find((b) => Number(b.source_device_id) === devId && Number(b.target_device_id) !== devId);

      const devs = [];
      const seen = new Set();
      const pushDev = (dObj) => {
        if (!dObj || !dObj.name) return;
        const k = String(dObj.id || dObj.name).toLowerCase();
        if (seen.has(k)) return;
        seen.add(k);
        devs.push(dObj);
      };

      for (const ru of realRules) {
        if (!ru || ru.enabled === false) continue;
        if (String(ru.remoteHex || ru.remote_hex || '').toUpperCase() === hxUp) pushDev(fmtRealRule(ru));
      }

      const pads = Object.assign({}, (m.facia && m.facia.pads) || {}, (r.facia && r.facia.pads) || {});
      for (const [, pad] of Object.entries(pads)) {
        if (!pad || typeof pad !== 'object') continue;
        const sb = pad.smartBind;
        if (sb && (sb.deviceName || sb.targetKey || sb.entity_id)) {
          const live = realByKey.get(String(sb.targetKey || '')) || {};
          pushDev({
            id: sb.targetKey || sb.entity_id || sb.deviceName,
            name: String(sb.deviceName || pad.label).replace(/^\[(ASH|GSH|Virtual|HB)\]\s*/i, '').trim(),
            kind: String(sb.kind || pad.icon || 'switch').toLowerCase(),
            active: live.on !== undefined ? Boolean(live.on) : true,
            status: live.on !== undefined ? (live.on ? 'On' : 'Off') : (sb.controlLabel || ''),
            zone: 1,
            source: 'facia_bind'
          });
        }
      }

      if (SHOWCASE_TARGETS[hxUp]) {
        for (const tid of SHOWCASE_TARGETS[hxUp]) pushDev(fmtTwinDev(tid, 1));
      }

      let carrierKind = 'physical_smart';
      let isPureLighting = false;
      if (!hasCustModel && !selfVirt && devs.length === 0 && (devId === 0x125C || pairedCnt > 0)) {
        carrierKind = 'master_lighting';
        isPureLighting = true;
      } else if (!hasCustModel && !selfVirt && devs.length === 0 && bTgt) {
        carrierKind = 'rf_relay';
        isPureLighting = true;
      } else if (hasCustModel) {
        carrierKind = linkedIsReal ? 'stencil_on_physical' : 'stencil_on_virtual';
      } else if (selfVirt) {
        carrierKind = 'virtual_smart';
      }

      const byZone = {};
      for (const dv of devs) {
        const zk = String(dv.zone || 1);
        if (!byZone[zk]) byZone[zk] = [];
        byZone[zk].push(dv);
      }

      summary[hxUp] = {
        hex: hxDisp,
        carrier_kind: carrierKind,
        is_virtual_carrier: carrierKind === 'stencil_on_virtual' || carrierKind === 'virtual_smart',
        is_pure_lighting: isPureLighting,
        linked_physical_hex: linkedIsReal ? ('0x' + linkedHxUp.slice(2)) : null,
        paired_bulb_zones: pairedCnt,
        relay_target_hex: bTgt ? ('0x' + Number(bTgt.target_device_id).toString(16).toUpperCase().padStart(4, '0')) : null,
        total_devices: devs.length,
        active_devices: devs.filter((x) => x.active).length,
        devices: devs,
        zones: byZone
      };
    }
    return summary;
  }

  async _fetchOrHealRemotes(hubUrl, twinPort) {
    const shadow = this._readShadowRemotes();
    let live = [];
    let fetchOk = false;
    try {
      const d = await this._httpGetJson(`${hubUrl}/api/remotes`, 1600);
      if (Array.isArray(d)) {
        live = d;
        fetchOk = true;
      } else if (d && Array.isArray(d.remotes)) {
        live = d.remotes;
        fetchOk = true;
      }
    } catch (_) {
      fetchOk = false;
    }
    // CRITICAL: Only auto-heal if the Hub ACTUALLY responded (fetchOk === true) with an empty/wiped list!
    // Never trigger a POST storm when /api/remotes merely timed out over Wi-Fi.
    const hubLooksWiped = fetchOk && ((live.length === 0 && shadow.length > 0)
      || (live.length === 1 && shadow.length >= 2 && Number(live[0].device_id) === 0x125C));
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

  _httpGetJson(urlStr, timeoutMs = 1800) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, val) => { if (!settled) { settled = true; fn(val); } };
      try {
        const u = new URL(urlStr);
        const req = http.request({
          hostname: u.hostname,
          port: u.port || 80,
          path: u.pathname + u.search,
          method: 'GET',
          timeout: timeoutMs,
          headers: { 'Accept': 'application/json', 'Connection': 'close' }
        }, (res) => {
          let b = '';
          res.on('data', (d) => (b += d));
          res.on('end', () => {
            if (res.statusCode >= 400) return done(reject, new Error('HTTP ' + res.statusCode));
            try { done(resolve, JSON.parse(b)); } catch (_) { done(reject, new Error('Invalid JSON')); }
          });
        });
        req.on('error', (e) => done(reject, e));
        req.on('timeout', () => { req.destroy(); done(reject, new Error('GET timeout')); });
        req.end();
      } catch (err) {
        done(reject, err);
      }
    });
  }

  _httpMethodJson(method, urlStr, payload, timeoutMs = 2400) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, val) => { if (!settled) { settled = true; fn(val); } };
      try {
        const data = JSON.stringify(payload || {});
        const u = new URL(urlStr);
        const req = http.request({
          hostname: u.hostname,
          port: u.port || 80,
          path: u.pathname + u.search,
          method: method || 'PUT',
          timeout: timeoutMs,
          headers: { 'Content-Type': 'application/json', 'Connection': 'close', 'Content-Length': Buffer.byteLength(data) }
        }, (res) => {
          let b = '';
          res.on('data', (d) => (b += d));
          res.on('end', () => { try { done(resolve, JSON.parse(b)); } catch (_) { done(resolve, { ok: res.statusCode < 400 }); } });
        });
        req.on('error', (e) => done(reject, e));
        req.on('timeout', () => { req.destroy(); done(reject, new Error(method + ' timeout')); });
        req.write(data);
        req.end();
      } catch (err) {
        done(reject, err);
      }
    });
  }

  _httpPostJson(urlStr, payload) {
    return this._httpMethodJson('POST', urlStr, payload, 2500);
  }
}

(() => new MiLightRemoteUiServer())();
