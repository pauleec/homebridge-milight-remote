'use strict';

const http = require('http');
const https = require('https');
const { SmartHomeTwinEngine, MiniMqttClient } = require('./smart-twin/twin_engine');

const PLUGIN_NAME = '@you-automate/homebridge-milight-studio';
const PLATFORM_NAME = 'MiLightStudioHub';

module.exports = (api) => {
  api.registerPlatform(PLUGIN_NAME, PLATFORM_NAME, MiLightStudioHubPlatform);
  api.registerPlatform(PLUGIN_NAME, 'MiLightRemoteStudio', MiLightStudioHubPlatform);
  api.registerPlatform(PLUGIN_NAME, 'MiLight3DTwinSandbox', MiLightStudioHubPlatform);
};

function clampNum(v, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n)) return lo;
  return Math.min(hi, Math.max(lo, n));
}

function rgbToHsvDeg(r, g, b) {
  const rn = clampNum(r, 0, 255) / 255;
  const gn = clampNum(g, 0, 255) / 255;
  const bn = clampNum(b, 0, 255) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h = Math.round(h * 60);
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : Math.round((d / max) * 100);
  return { h, s };
}


function hsvToRgb255(hDeg, sPct, vPct = 100) {
  const h = ((Number(hDeg) % 360) + 360) % 360;
  const s = clampNum(sPct, 0, 100) / 100;
  const v = clampNum(vPct, 0, 100) / 100;
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let r1 = 0, g1 = 0, b1 = 0;
  if (h < 60) { r1 = c; g1 = x; }
  else if (h < 120) { r1 = x; g1 = c; }
  else if (h < 180) { g1 = c; b1 = x; }
  else if (h < 240) { g1 = x; b1 = c; }
  else if (h < 300) { r1 = x; b1 = c; }
  else { r1 = c; b1 = x; }
  return {
    r: Math.round((r1 + m) * 255),
    g: Math.round((g1 + m) * 255),
    b: Math.round((b1 + m) * 255)
  };
}

function httpJsonRequest(urlStr, method = 'GET', bodyObj = null, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(urlStr); } catch (e) { return reject(e); }
    const lib = u.protocol === 'https:' ? https : http;
    const payload = bodyObj ? Buffer.from(JSON.stringify(bodyObj), 'utf8') : null;
    const req = lib.request(
      {
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: u.pathname + u.search,
        method,
        timeout: timeoutMs,
        headers: payload
          ? { 'Content-Type': 'application/json', 'Content-Length': payload.length }
          : { Accept: 'application/json' }
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode < 200 || res.statusCode >= 300) {
            return reject(new Error(`HTTP ${res.statusCode} on ${urlStr}`));
          }
          if (!raw.trim()) return resolve({});
          try { resolve(JSON.parse(raw)); } catch (_) { resolve({}); }
        });
      }
    );
    req.on('timeout', () => { req.destroy(new Error('Request timeout')); });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function cleanVirtualBaseName(rawName) {
  return String(rawName || '')
    .replace(/^\[Virtual\]\s*/i, '')
    .replace(/^(Z[0-9]+|S\+\/S-)\s+/i, '')
    .trim();
}

function resolveTwinSuite(dev, mode) {
  const room = String(dev.room || 'Whole Home').trim();
  if (mode === 'room_composite') {
    const slug = room.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'room';
    return { key: `room_${slug}`, label: room };
  }
  if (['Living Room', 'Study', 'Whole Home'].includes(room)) {
    return { key: 'suite_living_study', label: 'Living & Study' };
  }
  if (['Bedroom', 'Hall / Bath'].includes(room)) {
    return { key: 'suite_bed_bath', label: 'Bedroom & Bath' };
  }
  return { key: 'suite_garage_exterior', label: 'Garage & Exterior' };
}

function inferZoneCapabilities(remoteType, profileMode) {
  const rt = String(remoteType || 'fut089').toLowerCase();
  const pm = String(profileMode || '').toLowerCase();
  if (pm === 'dimmer' || rt === 'fut021' || rt === 'fut093') {
    return { color: false, ct: false };
  }
  if (pm === 'cct' || rt === 'cct' || rt === 'fut091' || rt === 'fut007') {
    return { color: false, ct: true };
  }
  if (pm === 'rgb' || rt === 'rgb' || rt === 'fut020' || rt === 'fut098') {
    return { color: true, ct: false };
  }
  if (pm === 'rgbw' || rt === 'rgbw' || rt === 'fut096') {
    return { color: true, ct: false, whiteCmd: true };
  }
  return { color: true, ct: true, whiteCmd: true };
}


const isReservedVoiceAllLights = (g, cfg) => !(cfg && cfg.exposeAllLightsAccessory === true) && (String(g?.id || '').toLowerCase() === 'all' || /^(all\s+lights?|lights?)$/i.test(String(g?.name || '').trim()));
class MiLightStudioHubPlatform {
  constructor(log, config, api) {
    this.log = log;
    this.config = config || {};
    this.api = api;
    this.accessories = new Map();
    this.twinAccMap = new Map();
    this.prefixMap = new Map();
    this.lightZoneMap = new Map(); // key: "0x125C:fut089:2" -> zone entry
    this.lightGroupMap = new Map(); // key: "group:all" | "group:area:indoor" | "group:custom:..." -> group entry
    this.lastHouseOrg = null;
    this.syncTimer = null;

    this.mqttHost = this.config.mqttHost || '127.0.0.1';
    this.mqttPort = Number(this.config.mqttPort) || 1883;
    this.hubUrl = String(this.config.hubUrl || 'http://192.168.7.121').replace(/\/+$/, '');
    this.exposeLights = (this.config.exposeLights !== false);
    this.exposeGroups = (this.config.exposeGroups !== false);
    this.syncIntervalSec = Math.max(15, Number(this.config.syncIntervalSec) || 60);
    this.coalesceWindowMs = clampNum(this.config.coalesceWindowMs ?? 85, 35, 300);

    this.defaultMode = this.config.exposureMode || 'none';
    this.enableTwin = (this.config.enableSmartHomeTwin !== false);
    this.twinPackagingMode = this.config.twinPackagingMode || 'suite_composite';
    this.twinNamePrefix = (this.config.twinNamePrefix !== undefined ? String(this.config.twinNamePrefix) : 'Twin').trim();
    this.twinPort = Number(this.config.twinPort) || 8588;

    this.api.on('didFinishLaunching', () => this._start());
    this.api.on('shutdown', () => {
      if (this.syncTimer) clearInterval(this.syncTimer);
    });
  }

  configureAccessory(accessory) {
    this.accessories.set(accessory.UUID, accessory);
  }

  _formatLabel(baseText) {
    const clean = cleanVirtualBaseName(baseText).replace(/[+/&]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!this.twinNamePrefix) return clean;
    if (clean.toLowerCase().startsWith(this.twinNamePrefix.toLowerCase() + ' ')) return clean;
    return `${this.twinNamePrefix} ${clean}`;
  }

  async _start() {
    const keepTwinUuids = new Set();

    if (this.enableTwin) {
      this.twin = new SmartHomeTwinEngine({
        mqttHost: this.mqttHost,
        mqttPort: this.mqttPort,
        httpPort: this.twinPort,
        hubUrl: this.hubUrl,
        haDiscovery: this.config.haDiscovery !== false,
        hbConfigPath: this.api.user.configPath(),
        log: this.log
      });
      this.twin.start();

      if (this.twinPackagingMode !== 'web_only') {
        if (this.twinPackagingMode === 'individual') {
          for (const dev of this.twin.devices.values()) {
            const uuid = this._ensureIndividualTwinAccessory(dev);
            if (uuid) keepTwinUuids.add(uuid);
          }
        } else {
          const groups = new Map();
          for (const dev of this.twin.devices.values()) {
            const suite = resolveTwinSuite(dev, this.twinPackagingMode);
            if (!groups.has(suite.key)) groups.set(suite.key, { ...suite, devs: [] });
            groups.get(suite.key).devs.push(dev);
          }
          for (const grp of groups.values()) {
            const uuid = this._ensureCompositeTwinAccessory(grp);
            if (uuid) keepTwinUuids.add(uuid);
          }
        }
      }

      this.twin.on('deviceUpdated', (dev, src) => {
        if (src !== 'homekit') this._syncTwinToHomeKit(dev);
      });
      this.twin.on('appleHomeProxyEvent', (ev) => {
        this._handleAppleHomeProxyEvent(ev);
      });
      this._syncAppleHomeProxyRules();
    }

    // Prune stale cached Twin accessories
    for (const [uuid, acc] of Array.from(this.accessories.entries())) {
      const sn = acc.getService(this.api.hap.Service.AccessoryInformation)?.getCharacteristic(this.api.hap.Characteristic.SerialNumber)?.value || '';
      if (String(sn).startsWith('TWIN-') && !keepTwinUuids.has(uuid)) {
        try {
          this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [acc]);
          this.accessories.delete(uuid);
          this.log.info(`[Smart Twin] Pruned legacy cached accessory: ${acc.displayName}`);
        } catch (_) {}
      }
    }

    this.mqtt = new MiniMqttClient(this.mqttHost, this.mqttPort, null, this.log);
    this.mqtt.subscribe(this.config.registryTopic || 'milight/remotes_registry/#');
    if (this.exposeLights) {
      this.mqtt.subscribe('milight/state/#');
      this.mqtt.subscribe('milight/studio/groups_sync');
    }
    this.mqtt.on('message', (topic, payload, isRetained) => {
      if (topic === 'milight/studio/groups_sync' && !isRetained && this.exposeLights) {
        this._forcePruneCustomGroupsOnce = true;
        this._syncHubLights().catch((e) => this.log.debug(`[Mi-Light Studio Hub] Hot group sync skipped: ${e.message}`));
        return;
      }
      if (topic.startsWith('milight/remotes_registry/')) {
        this._handleRegistry(payload);
      } else if (this.exposeLights && topic.startsWith('milight/state/')) {
        this._handleLightStateMqtt(topic, payload);
      } else if (!isRetained && topic.endsWith('/event')) {
        this._handleRemoteEvent(topic, payload);
      }
    });
    this.mqtt.connect();

    if (this.exposeLights) {
      await this._syncHubLights();
      this.syncTimer = setInterval(() => {
        this._syncHubLights().catch((e) => this.log.debug(`[Mi-Light Studio Hub] Periodic sync skipped: ${e.message}`));
      }, this.syncIntervalSec * 1000);
    } else {
      this._pruneRemovedHubLights(new Set());
    }
  }

  async _fetchAllHubZones() {
    let zoneProfiles = {};
    try {
      const meta = await httpJsonRequest(`${this.hubUrl}/api/remotes/studio_meta`, 'GET', null, 3500);
      const hOrg = (meta && (meta._house_org || meta.house_org)) || {};
      if (hOrg && typeof hOrg === 'object') {
        this.lastHouseOrg = hOrg;
        if (hOrg.zone_profiles) zoneProfiles = hOrg.zone_profiles;
      }
      await this._announceHbShStudioToHub(hOrg);
    } catch (_) {}

    const discovered = [];
    const seenKeys = new Set();

    // Primary: GET /aliases (paginated)
    try {
      let page = 1;
      let numPages = 1;
      while (page <= numPages && page <= 20) {
        const res = await httpJsonRequest(`${this.hubUrl}/aliases?page=${page}`, 'GET', null, 4000);
        if (Array.isArray(res.aliases)) {
          for (const item of res.aliases) {
            const devId = Number(item.device_id);
            const grpId = Number(item.group_id);
            const rType = String(item.device_type || 'fut089').toLowerCase();
            const alias = String(item.alias || '').trim();
            if (!alias || !Number.isFinite(devId)) continue;
            const hex = '0x' + devId.toString(16).toUpperCase().padStart(4, '0');
            const key = `${hex}:${rType}:${grpId}`;
            if (seenKeys.has(key)) continue;
            seenKeys.add(key);
            const prof = zoneProfiles[`${devId}:${grpId}`] || {};
            discovered.push({ key, webKey: `${rType}:${devId}:${grpId}`, hex, deviceId: devId, remoteType: rType, groupId: grpId, alias, profileMode: prof.mode || '', areaId: prof.area_id || '' });
          }
        }
        numPages = Number(res.num_pages) || 1;
        page++;
      }
    } catch (_) {}

    // Fallback: GET /settings -> group_id_aliases
    if (discovered.length === 0) {
      const settings = await httpJsonRequest(`${this.hubUrl}/settings`, 'GET', null, 4500);
      const map = settings.group_id_aliases || {};
      for (const [alias, spec] of Object.entries(map)) {
        if (!Array.isArray(spec) || spec.length < 3) continue;
        const rType = String(spec[0] || 'fut089').toLowerCase();
        const devId = Number(spec[1]);
        const grpId = Number(spec[2]);
        if (!alias || !Number.isFinite(devId)) continue;
        const hex = '0x' + devId.toString(16).toUpperCase().padStart(4, '0');
        const key = `${hex}:${rType}:${grpId}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        const prof = zoneProfiles[`${devId}:${grpId}`] || {};
        discovered.push({ key, webKey: `${rType}:${devId}:${grpId}`, hex, deviceId: devId, remoteType: rType, groupId: grpId, alias: String(alias).trim(), profileMode: prof.mode || '', areaId: prof.area_id || '' });
      }
    }

    try {
      const cacheFile = require('path').join(this.api.user.storagePath(), 'persist', 'milight-hub-topology.json');
      if (discovered.length > 0) {
        require('fs').writeFileSync(cacheFile, JSON.stringify({ updatedAt: Date.now(), zones: discovered, houseOrg: this.lastHouseOrg || {} }, null, 2), 'utf8');
      } else if (require('fs').existsSync(cacheFile)) {
        const cached = JSON.parse(require('fs').readFileSync(cacheFile, 'utf8'));
        if (Array.isArray(cached.zones) && cached.zones.length > 0) {
          if (!this.lastHouseOrg && cached.houseOrg) this.lastHouseOrg = cached.houseOrg;
          this.log.warn(`[Mi-Light Studio Hub] Hub ${this.hubUrl} unreachable at boot — hydrated ${cached.zones.length} zone(s) from persist/milight-hub-topology.json & scheduled fast retry`);
          setTimeout(() => { this._syncHubLights().catch(() => {}); }, 6000);
          setTimeout(() => { this._syncHubLights().catch(() => {}); }, 16000);
          return cached.zones;
        }
      }
    } catch (_) {}
    return discovered;
  }

  async _syncHubLights() {
    let zones = [];
    try {
      zones = await this._fetchAllHubZones();
    } catch (e) {
      this.log.warn(`[Mi-Light Studio Hub] Could not reach Hub at ${this.hubUrl}: ${e.message}`);
      return;
    }

    const activeUuids = new Set();
    for (const z of zones) {
      const uuid = this._ensureHubLightAccessory(z);
      if (uuid) activeUuids.add(uuid);
    }

    let groupDefs = [];
    if (this.exposeGroups && zones.length >= 2) {
      groupDefs = this._buildHubGroupDefinitions(zones, this.lastHouseOrg);
      for (const g of groupDefs) {
      if (isReservedVoiceAllLights(g, this.config || {})) continue;
        const gUuid = this._ensureHubGroupAccessory(g);
        if (gUuid) activeUuids.add(gUuid);
      }
    }

    this._pruneRemovedHubLights(activeUuids);
    try {
      const gws = await httpJsonRequest(`${this.hubUrl}/gateways`, 'GET', null, 3500);
      if (Array.isArray(gws)) {
        const nowTs = Date.now();
        for (const gw of gws) {
          const d = gw && gw.device;
          const st = gw && gw.state;
          if (!d || !st || typeof st !== 'object' || Object.keys(st).length === 0) continue;
          const devId = Number(d.device_id);
          const grpId = Number(d.group_id);
          const rType = String(d.device_type || 'fut089').toLowerCase();
          if (!Number.isFinite(devId) || !Number.isFinite(grpId)) continue;
          const hex = '0x' + devId.toString(16).toUpperCase().padStart(4, '0');
          const entry = this.lightZoneMap.get(`${hex}:${rType}:${grpId}`);
          if (!entry || nowTs < entry.ignoreInboundUntil) continue;
          const C = this.api.hap.Characteristic;
          if (st.state !== undefined) {
            const isOn = String(st.state).toUpperCase() === 'ON';
            entry.state.on = isOn;
            entry.svc.updateCharacteristic(C.On, isOn);
          }
          if (typeof st.level === 'number') {
            entry.state.bri = Math.round(clampNum(st.level, 0, 100));
            entry.svc.updateCharacteristic(C.Brightness, entry.state.bri);
          }
          if (entry.caps.ct && typeof st.color_temp === 'number') {
            entry.state.ct = Math.round(clampNum(st.color_temp, 153, 370));
            entry.svc.updateCharacteristic(C.ColorTemperature, entry.state.ct);
          }
        }
        this._recomputeGroupStatesFromMembers();
      }
    } catch (_) {}
    const exportedGroups = groupDefs.filter((g) => !isReservedVoiceAllLights(g, this.config || {}));
    const topoSig = `${zones.map((z) => `${z.key}:${z.alias}`).sort().join('|')}#${exportedGroups.map((g) => `${g.key}:${g.alias}`).sort().join('|')}`;
    if (this._lastSyncedTopoSig !== topoSig) {
      this._lastSyncedTopoSig = topoSig;
      this.log.info(`[Mi-Light Studio Hub] Synced ${zones.length} zone(s) and ${exportedGroups.length} voice sub-group(s) from ${this.hubUrl}`);
    }
  }


  async _announceHbShStudioToHub(curHouseOrg) {
    const now = Date.now();
    if (this._lastShAnnounceAt && now - this._lastShAnnounceAt < 240000) return;
    const detectFacingIp = () => new Promise((resolve) => {
      try {
        const dgram = require('dgram');
        const u = new URL(this.hubUrl);
        const s = dgram.createSocket('udp4');
        s.on('error', () => { try { s.close(); } catch (_) {} resolve(''); });
        s.connect(Number(u.port) || 80, u.hostname, () => {
          const addr = (s.address() && s.address().address) || '';
          try { s.close(); } catch (_) {}
          resolve(addr);
        });
      } catch (_) { resolve(''); }
    });
    let lanIp = await detectFacingIp();
    if (!lanIp || lanIp === '127.0.0.1') {
      const os = require('os');
      for (const list of Object.values(os.networkInterfaces())) {
        for (const iface of (list || [])) {
          if (iface && iface.family === 'IPv4' && !iface.internal) { lanIp = iface.address; break; }
        }
        if (lanIp && lanIp !== '127.0.0.1') break;
      }
    }
    if (!lanIp || lanIp === '127.0.0.1') return;
    const hbEntry = {
      active: true,
      platform: 'homebridge',
      url: `http://${lanIp}:${this.twinPort}/?studio=1`,
      uiUrl: `http://${lanIp}:8581`,
      twinPort: this.twinPort,
      updatedAt: now
    };
    const prevHb = (curHouseOrg && curHouseOrg._sh_studios && curHouseOrg._sh_studios.hb) || {};
    if (prevHb.url === hbEntry.url && prevHb.active === true && prevHb.updatedAt && now - prevHb.updatedAt < 240000) {
      this._lastShAnnounceAt = now;
      return;
    }
    const nextOrg = Object.assign({}, curHouseOrg || {}, {
      _sh_studios: Object.assign({}, (curHouseOrg && curHouseOrg._sh_studios) || {}, { hb: hbEntry })
    });
    await httpJsonRequest(`${this.hubUrl}/api/remotes/studio_meta`, 'POST', { _house_org: nextOrg }, 3500);
    this._lastShAnnounceAt = now;
  }

  _syncAppleHomeProxyRules() {
    if (!this.twin || !this.twin.routing || !Array.isArray(this.twin.routing.realRules)) return;
    for (const r of this.twin.routing.realRules) {
      if (r && r.targetType === 'apple_tv_proxy' && r.enabled !== false) {
        this._ensureAppleHomeProxyAccessory(r.proxyId || `proxy_${r.remoteHex}_z${r.zone}`, r.proxyName || r.name || 'Mi-Light HomeKit Proxy');
      }
    }
  }

  _ensureAppleHomeProxyAccessory(proxyId, displayName) {
    const S = this.api.hap.Service;
    const C = this.api.hap.Characteristic;
    const uuid = this.api.hap.uuid.generate(`milight-apple-home-proxy-${proxyId}`);
    this._proxyMap = this._proxyMap || new Map();
    let acc = this.accessories.get(uuid);
    const isNew = !acc;
    if (isNew) {
      acc = new this.api.platformAccessory(displayName, uuid);
    }
    acc.getService(S.AccessoryInformation)
      .setCharacteristic(C.Manufacturer, 'You-Automate / Apple Home Bridge')
      .setCharacteristic(C.Model, 'Mi-Light RF -> Apple TV Automation Dimmer Proxy')
      .setCharacteristic(C.SerialNumber, `MLPROXY-${String(proxyId).toUpperCase().slice(0, 24)}`);
    const svc = acc.getService(S.Lightbulb) || acc.addService(S.Lightbulb, displayName);
    const st = this._proxyMap.get(proxyId) || { on: false, bri: 100 };
    this._proxyMap.set(proxyId, st);
    if (!svc._proxyBound) {
      svc._proxyBound = true;
      svc.getCharacteristic(C.On).onGet(() => Boolean(st.on)).onSet((v) => { st.on = Boolean(v); });
      svc.getCharacteristic(C.Brightness).onGet(() => st.bri).onSet((v) => { st.bri = clampNum(v, 0, 100); });
    }
    if (isNew) {
      this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [acc]);
      this.accessories.set(uuid, acc);
      this.log.info(`[Apple Home Proxy] Published Apple TV Automation Proxy Dimmer: "${displayName}"`);
    }
    return { acc, svc, st };
  }

  _handleAppleHomeProxyEvent(ev) {
    if (!ev || !ev.proxyId) return;
    const C = this.api.hap.Characteristic;
    const { svc, st } = this._ensureAppleHomeProxyAccessory(ev.proxyId, ev.proxyName || 'Apple Home Proxy');
    const act = String(ev.action || 'on').toLowerCase();
    if (act === 'off' || act === 'zone_off') {
      st.on = false;
      svc.updateCharacteristic(C.On, false);
    } else {
      st.on = true;
      svc.updateCharacteristic(C.On, true);
      if (['brightness', 'slider', 'kelvin', 'color_temp'].includes(act) && Number.isFinite(ev.pct)) {
        st.bri = clampNum(Math.round(ev.pct), 1, 100);
        svc.updateCharacteristic(C.Brightness, st.bri);
      } else if (act === 'night_mode') {
        st.bri = 10;
        svc.updateCharacteristic(C.Brightness, 10);
      }
    }
  }

  _pruneRemovedHubLights(activeUuids) {
    // Resilience guard: NEVER unregister cached HomeKit accessories on empty/partial boot syncs (preserves HAP aid/iid for Alexa!)
    if (!activeUuids || activeUuids.size === 0) return;
    this._missingUuidStrikes = this._missingUuidStrikes || new Map();
    for (const u of activeUuids) this._missingUuidStrikes.delete(u);
    const forceCustom = Boolean(this._forcePruneCustomGroupsOnce);
    this._forcePruneCustomGroupsOnce = false;
    this._forcePruneCustomGroupsActive = forceCustom;
    for (const [uuid, acc] of Array.from(this.accessories.entries())) {
      const sn = acc.getService(this.api.hap.Service.AccessoryInformation)?.getCharacteristic(this.api.hap.Characteristic.SerialNumber)?.value || '';
      if ((String(sn).startsWith('MLS-') || String(sn).startsWith('MLSG-')) && !activeUuids.has(uuid)) {
        const isCustomGrpAcc = String(sn).startsWith('MLSG-CUSTOM-');
        const strikes = (this._missingUuidStrikes.get(uuid) || 0) + 1;
        this._missingUuidStrikes.set(uuid, strikes);
        if (!(isCustomGrpAcc && this._forcePruneCustomGroupsActive) && strikes < 5) continue;
        this._missingUuidStrikes.delete(uuid);
        for (const [gk, ge] of Array.from(this.lightGroupMap.entries())) {
          if (ge.uuid === uuid) this.lightGroupMap.delete(gk);
        }
        try {
          this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [acc]);
          this.accessories.delete(uuid);
          this.log.info(`[Mi-Light Studio Hub] Removed deleted Hub zone from HomeKit: ${acc.displayName}`);
        } catch (_) {}
      }
    }
  }

  _ensureHubLightAccessory(z) {
    const S = this.api.hap.Service;
    const C = this.api.hap.Characteristic;
    const uuid = this.api.hap.uuid.generate(`milight-studio-light-${z.key}`);
    const serial = `MLS-${z.hex}-${z.remoteType.toUpperCase()}-Z${z.groupId}`;
    const caps = inferZoneCapabilities(z.remoteType, z.profileMode);

    let acc = this.accessories.get(uuid);
    const isNew = !acc;
    if (isNew) {
      acc = new this.api.platformAccessory(z.alias, uuid);
    }

    const nameChanged = acc.displayName !== z.alias;
    acc.displayName = z.alias;
    acc.context.zoneKey = z.key;

    acc.getService(S.AccessoryInformation)
      .setCharacteristic(C.Manufacturer, 'You-Automate / MiBoxer')
      .setCharacteristic(C.Model, `${z.remoteType.toUpperCase()} Zone ${z.groupId} (${z.hex})`)
      .setCharacteristic(C.SerialNumber, serial);

    const svc = acc.getService(S.Lightbulb) || acc.addService(S.Lightbulb, z.alias);
    svc.displayName = z.alias;
    svc.setCharacteristic(C.Name, z.alias);
    if (C.ConfiguredName && svc.testCharacteristic(C.ConfiguredName)) {
      try { svc.removeCharacteristic(svc.getCharacteristic(C.ConfiguredName)); } catch (_) {}
    }

    let entry = this.lightZoneMap.get(z.key);
    if (!entry) {
      entry = {
        ...z,
        uuid,
        acc,
        svc,
        caps,
        state: { on: false, bri: 100, hue: 0, sat: 0, ct: 250, colorMode: 'ct' },
        pending: {},
        timer: null,
        lastWhiteSetAt: 0,
        ignoreInboundUntil: 0
      };
      this.lightZoneMap.set(z.key, entry);
    } else {
      entry.alias = z.alias;
      entry.acc = acc;
      entry.svc = svc;
      entry.caps = caps;
    }

    this._bindHubLightCharacteristics(entry);

    if (isNew) {
      this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [acc]);
      this.accessories.set(uuid, acc);
      this.log.info(`[Mi-Light Studio Hub] Registered Lightbulb: "${z.alias}" (${z.key})`);
    } else if (nameChanged) {
      this.api.updatePlatformAccessories([acc]);
      this.log.info(`[Mi-Light Studio Hub] Synced renamed zone -> "${z.alias}" (${z.key})`);
    }

    return uuid;
  }

  _bindHubLightCharacteristics(entry) {
    const C = this.api.hap.Characteristic;
    const { svc, caps } = entry;
    if (entry._hapCharsBound && entry._boundSvc === svc) return;
    entry._hapCharsBound = true;
    entry._boundSvc = svc;

    const onChar = svc.getCharacteristic(C.On);
    if (onChar.value === undefined || onChar.value === null) onChar.updateValue(Boolean(entry.state.on));
    onChar.onGet(() => Boolean(entry.state.on));
    onChar.onSet((v) => {
      const boolVal = (v === true || v === 1 || v === 'true' || v === '1');
      this._queueLightPatch(entry, { on: boolVal });
    });

    const briChar = svc.getCharacteristic(C.Brightness);
    if (briChar.value === undefined || briChar.value === null) briChar.updateValue(clampNum(entry.state.bri, 0, 100));
    briChar.onGet(() => clampNum(entry.state.bri, 0, 100));
    briChar.onSet((v) => {
      this._queueLightPatch(entry, { bri: clampNum(v, 0, 100) });
    });

    if (caps.color) {
      const hueChar = svc.getCharacteristic(C.Hue);
      if (hueChar.value === undefined || hueChar.value === null) hueChar.updateValue(clampNum(entry.state.hue, 0, 360));
      hueChar.onGet(() => clampNum(entry.state.hue, 0, 360));
      hueChar.onSet((v) => {
        if (entry.adaptiveLighting && entry.adaptiveLighting.isAdaptiveLightingActive()) {
          entry.adaptiveLighting.disableAdaptiveLighting();
        }
        this._queueLightPatch(entry, { hue: clampNum(v, 0, 360) });
      });

      const satChar = svc.getCharacteristic(C.Saturation);
      if (satChar.value === undefined || satChar.value === null) satChar.updateValue(clampNum(entry.state.sat, 0, 100));
      satChar.onGet(() => clampNum(entry.state.sat, 0, 100));
      satChar.onSet((v) => {
        if (entry.adaptiveLighting && entry.adaptiveLighting.isAdaptiveLightingActive()) {
          entry.adaptiveLighting.disableAdaptiveLighting();
        }
        this._queueLightPatch(entry, { sat: clampNum(v, 0, 100) });
      });
    }

    if (caps.ct) {
      const ctChar = svc.getCharacteristic(C.ColorTemperature);
      ctChar.setProps({ minValue: 153, maxValue: 370 });
      if (ctChar.value === undefined || ctChar.value === null || ctChar.value < 153) {
        ctChar.updateValue(clampNum(entry.state.ct || 250, 153, 370));
      }
      ctChar.onGet(() => clampNum(entry.state.ct || 250, 153, 370));
      ctChar.onSet((v) => {
        if (entry.state.on && entry.adaptiveLighting && entry.adaptiveLighting.isAdaptiveLightingActive()) {
          entry.adaptiveLighting.disableAdaptiveLighting();
        }
        this._queueLightPatch(entry, { ct: Math.round(clampNum(v, 153, 370)) });
      });

      if (caps.color && this.api.hap.AdaptiveLightingController && !entry.adaptiveLighting && entry.acc) {
        try {
          entry.adaptiveLighting = new this.api.hap.AdaptiveLightingController(svc);
          entry.acc.configureController(entry.adaptiveLighting);
        } catch (_) {}
      }
    }
  }

  _queueLightPatch(entry, patch) {
    Object.assign(entry.pending, patch);
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      const p = entry.pending;
      entry.pending = {};
      entry.timer = null;
      this._flushCoalescedLightCommand(entry, p);
    }, this.coalesceWindowMs);
  }

  async _flushCoalescedLightCommand(entry, p) {
    const C = this.api.hap.Characteristic;
    const now = Date.now();
    const hasColorWrite = (p.hue !== undefined || p.sat !== undefined);
    const hasCtWrite = (p.ct !== undefined);
    const hasBriWrite = (p.bri !== undefined);

    // Explicit OFF (when no turn-on brightness/color/ct accompanied it, or bri === 0)
    if ((p.on === false && !hasBriWrite && !hasColorWrite && !hasCtWrite) || (hasBriWrite && p.bri <= 0)) {
      entry.state.on = false;
      entry.ignoreInboundUntil = now + 1500;
      this._sendHubCommand(entry, { state: 'OFF' });
      return;
    }

    // Prevent background/pure CT writes from turning an OFF light ON
    if (!entry.state.on && p.on === undefined && !hasBriWrite && !hasColorWrite && hasCtWrite) {
      entry.state.ct = clampNum(Math.round(Number(p.ct) || 250), 153, 370);
      return;
    }

    const cmd = { state: 'ON' };
    entry.state.on = true;

    if (hasBriWrite && p.bri > 0) {
      entry.state.bri = Math.round(p.bri);
      cmd.level = entry.state.bri;
    }

    // Priority 1: CCT-only bulb ColorTemperature write
    if (hasCtWrite && entry.caps.ct) {
      p.ct = clampNum(Math.round(Number(p.ct) || 250), 153, 370);
      entry.state.ct = p.ct;
      entry.state.sat = 0;
      entry.state.colorMode = 'ct';
      cmd.color_temp = p.ct;
      if (entry.svc) {
        entry.svc.updateCharacteristic(C.ColorTemperature, p.ct);
        if (entry.caps.color) {
          entry.svc.updateCharacteristic(C.Saturation, 0);
        }
      }
    } else if (hasColorWrite && entry.caps.color) {
      const nextHue = p.hue !== undefined ? p.hue : entry.state.hue;
      const nextSat = p.sat !== undefined ? p.sat : entry.state.sat;
      entry.state.hue = Math.round(nextHue);
      entry.state.sat = Math.round(nextSat);

      // Center of Apple Home swatch / Alexa "set to White" (Saturation <= 5%) -> native Mi-Light White CCT mode!
      if (nextSat <= 5 && (entry.caps.ct || entry.caps.whiteCmd)) {
        entry.state.colorMode = 'ct';
        if (entry.caps.ct) {
          entry.state.ct = 250;
          cmd.color_temp = 250;
        } else {
          cmd.command = 'set_white';
        }
      } else {
        entry.state.colorMode = 'hs';
        cmd.hue = entry.state.hue;
        cmd.saturation = entry.state.sat;
      }
    }

    entry.ignoreInboundUntil = now + 1500;
    this._sendHubCommand(entry, cmd);
  }

  async _sendHubCommand(entry, cmdObj) {
    if (entry.isGroup) {
      return this._sendHubGroupBatchCommand(entry, cmdObj);
    }
    const url = `${this.hubUrl}/gateways/${entry.hex}/${entry.remoteType}/${entry.groupId}`;
    const prevChain = entry._cmdChain || Promise.resolve();
    entry._cmdChain = prevChain.then(async () => {
      try {
        let curMode = null;
        if (cmdObj.color_temp !== undefined || cmdObj.hue !== undefined || cmdObj.saturation !== undefined) {
          try {
            const cur = await httpJsonRequest(url, 'GET', null, 1200);
            if (cur && cur.color_mode) curMode = cur.color_mode;
          } catch (_) {}
        }

        entry.ignoreInboundUntil = Date.now() + 3500;
        if (cmdObj.color_temp !== undefined) {
          cmdObj.color_temp = clampNum(Math.round(Number(cmdObj.color_temp) || 250), 153, 370);
          if (curMode !== 'color_temp') {
            const whiteStep = { state: 'ON', command: 'set_white' };
            if (cmdObj.level !== undefined) whiteStep.level = cmdObj.level;
            await httpJsonRequest(url, 'PUT', whiteStep, 3500);
            await new Promise((r) => setTimeout(r, 300));
          }
          await httpJsonRequest(url, 'PUT', cmdObj, 3500);
          entry.ignoreInboundUntil = Date.now() + 2500;
          await new Promise((r) => setTimeout(r, 220));
        } else if (cmdObj.hue !== undefined || cmdObj.saturation !== undefined) {
          if (curMode === 'color_temp' && cmdObj.hue !== undefined && cmdObj.saturation !== undefined) {
            const hueStep = { state: 'ON', hue: cmdObj.hue };
            if (cmdObj.level !== undefined) hueStep.level = cmdObj.level;
            await httpJsonRequest(url, 'PUT', hueStep, 3500);
            await new Promise((r) => setTimeout(r, 560));
            await httpJsonRequest(url, 'PUT', { state: 'ON', saturation: cmdObj.saturation }, 3500);
          } else {
            await httpJsonRequest(url, 'PUT', cmdObj, 3500);
          }
          await new Promise((r) => setTimeout(r, 550));
        } else {
          await httpJsonRequest(url, 'PUT', cmdObj, 3500);
        }
      } catch (e) {
        this.log.warn(`[Mi-Light Studio Hub] Command failed on "${entry.alias}" (${url}): ${e.message}`);
      }
    });
    return entry._cmdChain;
  }

  _buildHubGroupDefinitions(zones, houseOrg) {
    const groups = [];
    const usedNames = new Set(zones.map((z) => z.alias.toLowerCase()));
    const safeGroupName = (raw) => {
      let candidate = String(raw || '').trim();
      if (!candidate) return '';
      if (usedNames.has(candidate.toLowerCase())) {
        candidate = `${candidate} Group`;
      }
      usedNames.add(candidate.toLowerCase());
      return candidate;
    };

    // 1. All Lights Master Group
    if (zones.length >= 2) {
      groups.push({
        key: 'group:all',
        serialId: 'ALL-LIGHTS',
        alias: safeGroupName('All Lights'),
        members: zones
      });
    }

    // 2. Area Groups (Indoor Lights, Outdoor & Fence Lights, etc.)
    const defaultAreas = [
      { id: 'indoor', name: 'Indoor' },
      { id: 'outdoor', name: 'Outdoor & Fence' }
    ];
    const areas = (houseOrg && Array.isArray(houseOrg.areas) && houseOrg.areas.length > 0)
      ? houseOrg.areas
      : defaultAreas;

    for (const ar of areas) {
      const arMembers = zones.filter((z) => {
        if (z.areaId) return z.areaId === ar.id;
        const lower = z.alias.toLowerCase();
        const isOut = /fence|garden|outdoor|patio|yard|deck|garage|balcony|gate|pool/.test(lower);
        return ar.id === 'outdoor' ? isOut : (ar.id === 'indoor' ? !isOut : false);
      });
      if (arMembers.length >= 2) {
        const rawArName = String(ar.name || ar.id).trim();
        const baseTitle = /lights$/i.test(rawArName) ? rawArName : `${rawArName} Lights`;
        const cleanTitle = safeGroupName(baseTitle);
        if (cleanTitle) {
          groups.push({
            key: `group:area:${ar.id}`,
            serialId: `AREA-${String(ar.id).toUpperCase().replace(/[^A-Z0-9]+/g, '-')}`,
            alias: cleanTitle,
            members: arMembers
          });
        }
      }
    }

    // 3. User-Created Custom Composed Groups (supports Nested `group:<id>` DAGs + Hybrid `hap:<id>` lights!)
    const customGroups = (houseOrg && Array.isArray(houseOrg.custom_groups)) ? houseOrg.custom_groups : [];
    const flattenCgKeys = (grpObj, visitedSet) => {
      const seen = visitedSet || new Set();
      const gidLow = String((grpObj && grpObj.id) || (grpObj && grpObj.name) || '').trim().toLowerCase();
      if (gidLow) {
        if (seen.has(gidLow)) return [];
        seen.add(gidLow);
      }
      const out = [];
      const added = new Set();
      const raws = (grpObj && Array.isArray(grpObj.member_keys)) ? grpObj.member_keys : [];
      for (const mk of raws) {
        const s = String(mk || '').trim();
        if (!s) continue;
        if (s.toLowerCase().startsWith('group:')) {
          const ref = s.slice(6).trim().toLowerCase();
          const child = customGroups.find((g) => g && (String(g.id || '').trim().toLowerCase() === ref || String(g.name || '').trim().toLowerCase() === ref));
          if (child) {
            for (const ck of flattenCgKeys(child, new Set(seen))) {
              if (!added.has(ck)) { added.add(ck); out.push(ck); }
            }
          }
        } else if (!added.has(s)) {
          added.add(s);
          out.push(s);
        }
      }
      return out;
    };

    for (const cg of customGroups) {
      if (isReservedVoiceAllLights(cg, this.config || {})) continue;
      if (!cg || !cg.id || !cg.name || !Array.isArray(cg.member_keys)) continue;
      // Skip duplicate auto-injected Indoor Lights / All Lights if Section 1 & 2 already built them cleanly
      const nmLow = String(cg.name || '').trim().toLowerCase();
      if ((cg.id === 'sync_all_lights' || nmLow === 'all lights') && groups.some((g) => g.key === 'group:all')) continue;
      if ((cg.id === 'sync_indoor_lights' || nmLow === 'indoor lights') && groups.some((g) => g.key === 'group:area:indoor')) continue;

      const flatKeys = flattenCgKeys(cg);
      const mSet = new Set(flatKeys);
      const hapTargets = flatKeys.filter((k) => k.toLowerCase().startsWith('hap:')).map((k) => k.slice(4));
      const cgMembers = zones.filter((z) => mSet.has(z.webKey) || mSet.has(z.key));

      if (cgMembers.length >= 1 || hapTargets.length >= 1) {
        const cleanTitle = safeGroupName(cg.name);
        if (cleanTitle) {
          groups.push({
            key: `group:custom:${cg.id}`,
            serialId: `CUSTOM-${String(cg.id).toUpperCase().replace(/[^A-Z0-9]+/g, '-')}`,
            alias: cleanTitle,
            members: cgMembers,
            hapTargets
          });
        }
      }
    }

    return groups;
  }

  _ensureHubGroupAccessory(g) {
    const S = this.api.hap.Service;
    const C = this.api.hap.Characteristic;
    const uuid = this.api.hap.uuid.generate(`milight-studio-group-${g.key}`);
    const serial = `MLSG-${g.serialId}`;

    const memberCaps = g.members.map((m) => inferZoneCapabilities(m.remoteType, m.profileMode));
    const caps = {
      color: memberCaps.some((c) => c.color),
      ct: memberCaps.some((c) => c.ct),
      whiteCmd: memberCaps.some((c) => c.whiteCmd)
    };

    let acc = this.accessories.get(uuid);
    const isNew = !acc;
    if (isNew) {
      acc = new this.api.platformAccessory(g.alias, uuid);
    }

    const nameChanged = acc.displayName !== g.alias;
    acc.displayName = g.alias;
    acc.context.groupKey = g.key;

    acc.getService(S.AccessoryInformation)
      .setCharacteristic(C.Manufacturer, 'You-Automate / MiBoxer')
      .setCharacteristic(C.Model, `Synchronized Light Group (${g.members.length} Zones)`)
      .setCharacteristic(C.SerialNumber, serial);

    const svc = acc.getService(S.Lightbulb) || acc.addService(S.Lightbulb, g.alias);
    svc.displayName = g.alias;
    svc.setCharacteristic(C.Name, g.alias);
    if (C.ConfiguredName && svc.testCharacteristic(C.ConfiguredName)) {
      try { svc.removeCharacteristic(svc.getCharacteristic(C.ConfiguredName)); } catch (_) {}
    }

    let entry = this.lightGroupMap.get(g.key);
    if (!entry) {
      entry = {
        isGroup: true,
        key: g.key,
        alias: g.alias,
        members: g.members,
        uuid,
        acc,
        svc,
        caps,
        state: { on: false, bri: 100, hue: 0, sat: 0, ct: 250, colorMode: 'ct' },
        pending: {},
        timer: null,
        lastWhiteSetAt: 0,
        ignoreInboundUntil: 0
      };
      this.lightGroupMap.set(g.key, entry);
    } else {
      entry.alias = g.alias;
      entry.members = g.members;
    entry.hapTargets = Array.isArray(g.hapTargets) ? g.hapTargets : [];
      entry.acc = acc;
      entry.svc = svc;
      entry.caps = caps;
    }

    this._bindHubLightCharacteristics(entry);

    if (isNew) {
      this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [acc]);
      this.accessories.set(uuid, acc);
      this.log.info(`[Mi-Light Studio Hub] Registered Group Lightbulb for Siri/Alexa: "${g.alias}" (${g.members.length} zones)`);
    } else if (nameChanged) {
      this.api.updatePlatformAccessories([acc]);
      this.log.info(`[Mi-Light Studio Hub] Updated Group Lightbulb name -> "${g.alias}"`);
    }

    return uuid;
  }

  async _sendHubGroupBatchCommand(groupEntry, cmdObj) {
    const members = Array.isArray(groupEntry.members) ? groupEntry.members : [];
    const hapTargets = Array.isArray(groupEntry.hapTargets) ? groupEntry.hapTargets : [];
    if (members.length === 0 && hapTargets.length === 0) return;

    if (hapTargets.length > 0) {
      const twinPort = Number((this.config && this.config.twinPort) || 8588);
      const isOnCmd = String(cmdObj.state || cmdObj.status || 'ON').toUpperCase() !== 'OFF';
      for (const hk of hapTargets) {
        const parts = String(hk).split(':');
        const aid = Number(parts[0]) || undefined;
        httpJsonRequest(`http://127.0.0.1:${twinPort}/api/test_rule`, 'POST', {
          hapTarget: { key: hk, aid },
          action: isOnCmd ? 'on' : 'off',
          brightness: cmdObj.level,
          hue: cmdObj.hue,
          saturation: cmdObj.saturation,
          color_temp: cmdObj.color_temp
        }, 1800).catch(() => {});
      }
    }
    if (members.length === 0) return;

    const C = this.api.hap.Characteristic;
    const isTurningOn = String(cmdObj.state || cmdObj.status || 'ON').toUpperCase() !== 'OFF';
    const lockUntil = Date.now() + 4200;
    groupEntry.ignoreInboundUntil = lockUntil;

    // Immediately sync all member zone accessories in HomeKit/Alexa & lock against stale MQTT mid-batch bounce!
    for (const m of members) {
      const zEntry = this.lightZoneMap.get(m.key);
      if (zEntry) {
        zEntry.ignoreInboundUntil = lockUntil;
        zEntry.state.on = isTurningOn;
        zEntry.svc.updateCharacteristic(C.On, isTurningOn);
        if (isTurningOn && typeof cmdObj.level === 'number') {
          zEntry.state.bri = clampNum(Math.round(cmdObj.level), 1, 100);
          zEntry.svc.updateCharacteristic(C.Brightness, zEntry.state.bri);
        }
      }
    }

    const normUpdate = {
      state: isTurningOn ? 'ON' : 'OFF',
      status: isTurningOn ? 'ON' : 'OFF'
    };
    if (isTurningOn) {
      if (typeof cmdObj.level === 'number') {
        normUpdate.level = clampNum(Math.round(cmdObj.level), 1, 100);
      } else {
        normUpdate.level = clampNum(Math.round(groupEntry.state.bri || 100), 10, 100);
      }
      if (cmdObj.color_temp !== undefined) {
        const kvNorm = Math.round(clampNum(((Number(cmdObj.color_temp) - 153) / (370 - 153)) * 100, 0, 100));
        normUpdate.kelvin = kvNorm;
      } else if (cmdObj.command === 'set_white') {
        normUpdate.command = 'set_white';
      } else if (cmdObj.hue !== undefined || cmdObj.saturation !== undefined) {
        normUpdate.color = hsvToRgb255(cmdObj.hue ?? groupEntry.state.hue, cmdObj.saturation ?? groupEntry.state.sat, 100);
      }
    }

    // Group members by (hex, remoteType) for Group-0 Master Broadcast + paced 55ms per-zone HTTP PUTs!
    const byRemote = new Map();
    for (const m of members) {
      const rk = `${m.hex}:${m.remoteType}`;
      if (!byRemote.has(rk)) byRemote.set(rk, []);
      byRemote.get(rk).push(m);
    }

    for (const [rk, remMembers] of byRemote.entries()) {
      const [hexId, rType] = rk.split(':');
      let totalPairedOnRemote = 0;
      for (const z of this.lightZoneMap.values()) {
        if (z.hex === hexId && z.remoteType === rType) totalPairedOnRemote++;
      }

      if (totalPairedOnRemote >= 4 && remMembers.length === totalPairedOnRemote) {
        try {
          await httpJsonRequest(`${this.hubUrl}/gateways/${hexId}/${rType}/0?fmt=normalized`, 'PUT', normUpdate, 3500);
          await new Promise((r) => setTimeout(r, 65));
        } catch (_) {}
      }

      for (let i = 0; i < remMembers.length; i++) {
        const m = remMembers[i];
        const zEnt = this.lightZoneMap.get(m.key);
        try {
          if (isTurningOn && cmdObj.color_temp !== undefined && (!zEnt || zEnt.state.colorMode !== 'ct')) {
            await httpJsonRequest(`${this.hubUrl}/gateways/${m.hex}/${m.remoteType}/${m.groupId}`, 'PUT', { state: 'ON', command: 'set_white' }, 3500);
            await new Promise((r) => setTimeout(r, 250));
            if (zEnt) { zEnt.state.colorMode = 'ct'; zEnt.state.sat = 0; }
          }
          await httpJsonRequest(`${this.hubUrl}/gateways/${m.hex}/${m.remoteType}/${m.groupId}?fmt=normalized`, 'PUT', normUpdate, 3500);
          if (zEnt && isTurningOn && cmdObj.color_temp !== undefined) {
            zEnt.state.ct = clampNum(Math.round(Number(cmdObj.color_temp)), 153, 370);
          }
        } catch (e) {
          this.log.warn(`[Mi-Light Studio Hub] Group member command failed on "${m.alias}": ${e.message}`);
        }
        if (i < remMembers.length - 1) {
          await new Promise((r) => setTimeout(r, 85));
        }
      }
    }
  }

  _recomputeGroupStatesFromMembers() {
    const C = this.api.hap.Characteristic;
    const now = Date.now();
    for (const grpEntry of this.lightGroupMap.values()) {
      if (now < grpEntry.ignoreInboundUntil) continue;
      const memberEntries = grpEntry.members
        .map((m) => this.lightZoneMap.get(m.key))
        .filter(Boolean);
      if (memberEntries.length === 0) continue;

      const onMembers = memberEntries.filter((me) => me.state.on);
      const anyOn = memberEntries.length > 0 && onMembers.length === memberEntries.length;
      if (grpEntry.state.on !== anyOn) {
        grpEntry.state.on = anyOn;
        grpEntry.svc.updateCharacteristic(C.On, anyOn);
      }
      if (anyOn) {
        const avgBri = Math.round(onMembers.reduce((s, me) => s + (me.state.bri || 100), 0) / onMembers.length);
        if (grpEntry.state.bri !== avgBri) {
          grpEntry.state.bri = avgBri;
          grpEntry.svc.updateCharacteristic(C.Brightness, avgBri);
        }
        const lead = onMembers[0].state;
        if (grpEntry.caps.color && lead.colorMode === 'hs') {
          grpEntry.state.hue = lead.hue;
          grpEntry.state.sat = lead.sat;
          grpEntry.svc.updateCharacteristic(C.Hue, lead.hue);
          grpEntry.svc.updateCharacteristic(C.Saturation, lead.sat);
        } else if (grpEntry.caps.ct && lead.ct) {
          grpEntry.state.ct = lead.ct;
          grpEntry.svc.updateCharacteristic(C.ColorTemperature, clampNum(lead.ct, 153, 370));
        }
      }
    }
  }

  _handleLightStateMqtt(topic, payload) {
    // Topic: milight/state/0x125C/fut089/2
    const parts = topic.split('/');
    if (parts.length < 5) return;
    const rawDev = parts[2];
    const rType = String(parts[3] || '').toLowerCase();
    const grpId = Number(parts[4]);
    if (!Number.isFinite(grpId)) return;

    const devNum = rawDev.toLowerCase().startsWith('0x') ? parseInt(rawDev, 16) : parseInt(rawDev, 10);
    if (!Number.isFinite(devNum)) return;
    const hex = '0x' + devNum.toString(16).toUpperCase().padStart(4, '0');
    const key = `${hex}:${rType}:${grpId}`;

    const entry = this.lightZoneMap.get(key);
    if (!entry || Date.now() < entry.ignoreInboundUntil) return;
    if (!payload || !payload.trim()) return;

    let data;
    try { data = JSON.parse(payload); } catch (_) { return; }
    if (!data || typeof data !== 'object' || Object.keys(data).length === 0) return;

    const C = this.api.hap.Characteristic;
    const { svc, caps } = entry;

    if (data.state !== undefined) {
      const isOn = String(data.state).toUpperCase() === 'ON';
      entry.state.on = isOn;
      svc.updateCharacteristic(C.On, isOn);
    }

    if (data.level !== undefined) {
      entry.state.bri = Math.round(clampNum(data.level, 0, 100));
      svc.updateCharacteristic(C.Brightness, entry.state.bri);
    } else if (data.brightness !== undefined) {
      entry.state.bri = Math.round(clampNum((Number(data.brightness) / 255) * 100, 0, 100));
      svc.updateCharacteristic(C.Brightness, entry.state.bri);
    }

    const isWhiteMode = (
      data.color_mode === 'color_temp' ||
      data.bulb_mode === 'white' ||
      data.effect === 'white_mode'
    );

    if (isWhiteMode) {
      entry.state.colorMode = 'ct';
      entry.state.sat = 0;
      if (caps.color) {
        svc.updateCharacteristic(C.Saturation, 0);
      }
      if (caps.ct && data.color_temp !== undefined) {
        entry.state.ct = Math.round(clampNum(data.color_temp, 153, 370));
        svc.updateCharacteristic(C.ColorTemperature, entry.state.ct);
      }
    } else if (caps.color) {
      if (data.hue !== undefined || data.saturation !== undefined) {
        if (data.hue !== undefined) entry.state.hue = Math.round(clampNum(data.hue, 0, 360));
        if (data.saturation !== undefined) entry.state.sat = Math.round(clampNum(data.saturation, 0, 100));
        entry.state.colorMode = 'hs';
        svc.updateCharacteristic(C.Hue, entry.state.hue);
        svc.updateCharacteristic(C.Saturation, entry.state.sat);
      } else if (data.color && typeof data.color === 'object' && data.color_mode === 'rgb') {
        const hs = rgbToHsvDeg(data.color.r, data.color.g, data.color.b);
        entry.state.hue = hs.h;
        entry.state.sat = hs.s;
        entry.state.colorMode = 'hs';
        svc.updateCharacteristic(C.Hue, hs.h);
        svc.updateCharacteristic(C.Saturation, hs.s);
      }
    }
    this._recomputeGroupStatesFromMembers();
  }

  _handleRegistry(payload) {
    if (!payload || !payload.trim()) return;
    try {
      const m = JSON.parse(payload);
      const devId = Number(m.device_id ?? m.id ?? 0);
      if (!devId) return;
      const hex = '0x' + devId.toString(16).toUpperCase().padStart(4, '0');
      const uuid = this.api.hap.uuid.generate(`milight-remote-${hex}`);
      const effMode = this.defaultMode;
      const prefix = String(m.topic_prefix || m.prefix || `milight/actions/rem_${devId.toString(16).toLowerCase()}`).replace(/\/+$/, '');

      if (m.active === false || effMode === 'none' || effMode === 'ignore') {
        const existing = this.accessories.get(uuid);
        if (existing) {
          this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [existing]);
          this.accessories.delete(uuid);
        }
        this.prefixMap.set(prefix, { uuid, acc: null, prefix, hex });
        this.mqtt.subscribe(`${prefix}/zone/+/event`);
        return;
      }

      const S = this.api.hap.Service, C = this.api.hap.Characteristic;
      const numZones = Math.min(Math.max(Number(m.num_zones ?? m.zones ?? 8), 1), 16);
      const friendlyName = m.name || `MiBoxer Remote (${hex})`;
      let acc = this.accessories.get(uuid);
      const isNew = !acc;
      if (isNew) acc = new this.api.platformAccessory(friendlyName, uuid);
      acc.getService(S.AccessoryInformation)
        .setCharacteristic(C.Manufacturer, 'MiBoxer / Mi-Light')
        .setCharacteristic(C.Model, m.visual_model || 'FUT089')
        .setCharacteristic(C.SerialNumber, hex);

      const lbl = acc.getService(S.ServiceLabel) || acc.addService(S.ServiceLabel, friendlyName);
      lbl.setCharacteristic(C.ServiceLabelNamespace, C.ServiceLabelNamespace.ARABIC_NUMERALS);
      for (let z = 0; z <= numZones; z++) {
        const sub = `zone-${z}`;
        const zName = z === 0 ? 'All Zones Master' : `Zone ${z}`;
        const sw = acc.getServiceById(S.StatelessProgrammableSwitch, sub) || acc.addService(S.StatelessProgrammableSwitch, zName, sub);
        sw.setCharacteristic(C.Name, zName);
        sw.setCharacteristic(C.ServiceLabelIndex, z + 1);
      }
      if (isNew) {
        this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [acc]);
        this.accessories.set(uuid, acc);
      }
      this.prefixMap.set(prefix, { uuid, acc, prefix, hex });
      this.mqtt.subscribe(`${prefix}/zone/+/event`);
    } catch (_) {}
  }

  _handleRemoteEvent(topic, payload) {
    const m = topic.match(/^(.*)\/zone\/(\d+)\/event$/);
    if (!m) return;
    const entry = this.prefixMap.get(m[1]);
    if (!entry || !entry.acc) return;
    const z = Number(m[2]);
    let data = {};
    try { data = JSON.parse(payload); } catch (_) {}
    const act = String(data.gesture_action || data.action || '').toLowerCase();
    const gest = String(data.gesture || 'single').toLowerCase();
    const C = this.api.hap.Characteristic, S = this.api.hap.Service;
    const hkEvent = (gest === 'long' || act === 'night_mode')
      ? C.ProgrammableSwitchEvent.LONG_PRESS
      : (gest === 'double' || gest === 'triple' || act.endsWith('_double') || act === 'set_white' || act === 'mode')
      ? C.ProgrammableSwitchEvent.DOUBLE_PRESS
      : C.ProgrammableSwitchEvent.SINGLE_PRESS;
    const sw = entry.acc.getServiceById(S.StatelessProgrammableSwitch, `zone-${z}`);
    if (sw) sw.getCharacteristic(C.ProgrammableSwitchEvent).updateValue(hkEvent);
  }

  _bindDeviceCharacteristics(svc, dev) {
    const C = this.api.hap.Characteristic;
    const pushPatch = (patch) => this.twin.applyExternalPatch(dev.id, patch, 'homekit');

    if (dev.kind === 'curtain' || dev.kind === 'blind') {
      svc.getCharacteristic(C.TargetPosition).onSet((v) => pushPatch({ position: Number(v), open: Number(v) > 3 }));
    } else if (dev.kind === 'garage' || dev.kind === 'gate') {
      svc.getCharacteristic(C.TargetDoorState).onSet((v) => {
        const open = (v === C.TargetDoorState.OPEN);
        pushPatch({ open, position: open ? 100 : 0 });
      });
    } else if (dev.kind === 'ac' || dev.kind === 'radiator') {
      svc.getCharacteristic(C.TargetHeatingCoolingState).onSet((v) => {
        const hvacMode = v === C.TargetHeatingCoolingState.OFF ? 'off' : (v === C.TargetHeatingCoolingState.HEAT ? 'heat' : 'cool');
        pushPatch({ active: hvacMode !== 'off', hvacMode });
      });
      svc.getCharacteristic(C.TargetTemperature).setProps({ minValue: 16, maxValue: 30, minStep: 1 }).onSet((v) => pushPatch({ targetTemp: Number(v) }));
    } else if (dev.kind === 'fan') {
      svc.getCharacteristic(C.Active).onSet((v) => pushPatch({ active: Boolean(v) }));
      svc.getCharacteristic(C.RotationSpeed).onSet((v) => pushPatch({ speed: Number(v), active: Number(v) > 0 }));
    } else if (dev.kind === 'sprinkler') {
      svc.setCharacteristic(C.ValveType, C.ValveType.IRRIGATION);
      svc.getCharacteristic(C.Active).onSet((v) => pushPatch({ active: Boolean(v) }));
    } else if (dev.kind === 'humidifier') {
      svc.getCharacteristic(C.Active).onSet((v) => pushPatch({ active: Boolean(v) }));
      if (C.RelativeHumidityHumidifierThreshold) {
        svc.getCharacteristic(C.RelativeHumidityHumidifierThreshold).onSet((v) => pushPatch({ humidity: Number(v), active: Number(v) > 0 }));
      }
    } else if (dev.kind === 'media') {
      svc.getCharacteristic(C.On).onSet((v) => pushPatch({ on: Boolean(v) }));
    } else if (dev.kind === 'purifier') {
      svc.getCharacteristic(C.Active).onSet((v) => pushPatch({ active: Boolean(v) }));
      svc.getCharacteristic(C.TargetAirPurifierState).onSet((v) => pushPatch({ autoMode: Number(v) === 1 }));
      svc.getCharacteristic(C.RotationSpeed).onSet((v) => pushPatch({ speed: Number(v), active: Number(v) > 0 }));
    } else if (dev.kind === 'lock') {
      svc.getCharacteristic(C.LockTargetState).onSet((v) => pushPatch({ locked: Number(v) === C.LockTargetState.SECURED }));
    } else if (dev.kind === 'occupancy' || dev.kind === 'motion') {
      // Read-only HomeKit sensor driven by 2.4GHz RF & 3D Twin
    } else if (dev.kind === 'outlet') {
      svc.getCharacteristic(C.On).onSet((v) => pushPatch({ on: Boolean(v) }));
    } else if (dev.kind === 'security') {
      const codeToMode = { 0: 'stay', 1: 'away', 2: 'night', 3: 'disarmed', 4: 'triggered' };
      svc.getCharacteristic(C.SecuritySystemTargetState).onSet((v) => pushPatch({ stateCode: Number(v), mode: codeToMode[Number(v)] || 'disarmed' }));
    } else if (dev.kind === 'cct_light') {
      svc.getCharacteristic(C.On).onSet((v) => pushPatch({ on: Boolean(v) }));
      svc.getCharacteristic(C.Brightness).onSet((v) => pushPatch({ bri: Number(v), on: Number(v) > 0 }));
      svc.getCharacteristic(C.ColorTemperature).setProps({ minValue: 153, maxValue: 370 }).onSet((v) => pushPatch({ ct: Number(v), colorMode: 'ct' }));
    } else if (dev.kind === 'rgb_light') {
      svc.getCharacteristic(C.On).onSet((v) => pushPatch({ on: Boolean(v) }));
      svc.getCharacteristic(C.Brightness).onSet((v) => pushPatch({ bri: Number(v), on: Number(v) > 0 }));
      svc.getCharacteristic(C.Hue).onSet((v) => pushPatch({ hue: Number(v), colorMode: 'hs' }));
      svc.getCharacteristic(C.Saturation).onSet((v) => pushPatch({ sat: Number(v), colorMode: 'hs' }));
    } else {
      svc.getCharacteristic(C.On).onSet((v) => pushPatch({ on: Boolean(v), scene: v ? 'party' : 'day' }));
    }
  }

  _serviceTypeForKind(kind) {
    const S = this.api.hap.Service;
    const svcMap = {
      curtain: S.WindowCovering, blind: S.WindowCovering,
      garage: S.GarageDoorOpener, gate: S.GarageDoorOpener,
      ac: S.Thermostat, radiator: S.Thermostat,
      fan: S.Fanv2, purifier: S.AirPurifier, humidifier: S.HumidifierDehumidifier, media: S.Switch,
      sprinkler: S.Valve, outlet: S.Outlet,
      lock: S.LockMechanism, security: S.SecuritySystem,
      occupancy: S.OccupancySensor, motion: S.MotionSensor,
      rgb_light: S.Lightbulb, cct_light: S.Lightbulb, scene: S.Switch
    };
    return svcMap[kind] || S.Switch;
  }

  _ensureCompositeTwinAccessory(grp) {
    const S = this.api.hap.Service, C = this.api.hap.Characteristic;
    const uuid = this.api.hap.uuid.generate(`milight-smart-twin-grp-${grp.key}`);
    const hubTitle = this._formatLabel(grp.label);
    let acc = this.accessories.get(uuid);
    const isNew = !acc;
    if (isNew) acc = new this.api.platformAccessory(hubTitle, uuid);
    acc.displayName = hubTitle;

    acc.getService(S.AccessoryInformation)
      .setCharacteristic(C.Manufacturer, 'VirtualSmartWorld 3D Twin')
      .setCharacteristic(C.Model, `3D Room Hub (${grp.devs.length} Virtual Devices)`)
      .setCharacteristic(C.SerialNumber, `TWIN-GRP-${grp.key.toUpperCase()}`);

    const validSubtypes = new Set(grp.devs.map(d => d.id));
    for (const s of [...acc.services]) {
      if (s.UUID !== S.AccessoryInformation.UUID && (!s.subtype || !validSubtypes.has(s.subtype))) {
        acc.removeService(s);
      }
    }

    for (const dev of grp.devs) {
      const targetSvcType = this._serviceTypeForKind(dev.kind);
      const svcLabel = this._formatLabel(dev.name);
      let svc = acc.getServiceById(targetSvcType, dev.id);
      if (!svc) svc = acc.addService(targetSvcType, svcLabel, dev.id);
      svc.displayName = svcLabel;
      svc.setCharacteristic(C.Name, svcLabel);
      if (C.ConfiguredName) {
        if (!svc.testCharacteristic(C.ConfiguredName)) svc.addOptionalCharacteristic(C.ConfiguredName);
        svc.updateCharacteristic(C.ConfiguredName, svcLabel);
      }
      this._bindDeviceCharacteristics(svc, dev);
      this.twinAccMap.set(dev.id, { acc, svc });
      this._syncTwinToHomeKit(dev);
    }

    if (isNew) {
      this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [acc]);
      this.accessories.set(uuid, acc);
    } else {
      this.api.updatePlatformAccessories([acc]);
    }
    return uuid;
  }

  _ensureIndividualTwinAccessory(dev) {
    const S = this.api.hap.Service, C = this.api.hap.Characteristic;
    const uuid = this.api.hap.uuid.generate(`milight-smart-twin-${dev.id}`);
    const devLabel = this._formatLabel(dev.name);
    let acc = this.accessories.get(uuid);
    const isNew = !acc;
    if (isNew) acc = new this.api.platformAccessory(devLabel, uuid);
    acc.displayName = devLabel;

    acc.getService(S.AccessoryInformation)
      .setCharacteristic(C.Manufacturer, 'VirtualSmartWorld 3D Twin')
      .setCharacteristic(C.Model, `Virtual ${dev.kind.toUpperCase()}`)
      .setCharacteristic(C.SerialNumber, `TWIN-${dev.id.toUpperCase()}`);

    const targetSvcType = this._serviceTypeForKind(dev.kind);
    const svc = acc.getService(targetSvcType) || acc.addService(targetSvcType, devLabel);
    svc.displayName = devLabel;
    svc.setCharacteristic(C.Name, devLabel);
    if (C.ConfiguredName) {
      if (!svc.testCharacteristic(C.ConfiguredName)) svc.addOptionalCharacteristic(C.ConfiguredName);
      svc.updateCharacteristic(C.ConfiguredName, devLabel);
    }
    this._bindDeviceCharacteristics(svc, dev);

    if (isNew) {
      this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [acc]);
      this.accessories.set(uuid, acc);
    } else {
      this.api.updatePlatformAccessories([acc]);
    }
    this.twinAccMap.set(dev.id, { acc, svc });
    this._syncTwinToHomeKit(dev);
    return uuid;
  }

  _syncTwinToHomeKit(dev) {
    const item = this.twinAccMap.get(dev.id);
    if (!item) return;
    const { svc } = item;
    const C = this.api.hap.Characteristic;
    if (dev.kind === 'curtain' || dev.kind === 'blind') {
      svc.updateCharacteristic(C.CurrentPosition, dev.position || 0);
      svc.updateCharacteristic(C.TargetPosition, dev.position || 0);
      svc.updateCharacteristic(C.PositionState, C.PositionState.STOPPED);
    } else if (dev.kind === 'garage' || dev.kind === 'gate') {
      svc.updateCharacteristic(C.CurrentDoorState, dev.open ? C.CurrentDoorState.OPEN : C.CurrentDoorState.CLOSED);
      svc.updateCharacteristic(C.TargetDoorState, dev.open ? C.TargetDoorState.OPEN : C.TargetDoorState.CLOSED);
    } else if (dev.kind === 'ac' || dev.kind === 'radiator') {
      const curSt = !dev.active || dev.hvacMode === 'off' ? C.CurrentHeatingCoolingState.OFF : (dev.hvacMode === 'heat' ? C.TargetHeatingCoolingState.HEAT : C.CurrentHeatingCoolingState.COOL);
      const tgtSt = !dev.active || dev.hvacMode === 'off' ? C.TargetHeatingCoolingState.OFF : (dev.hvacMode === 'heat' ? C.TargetHeatingCoolingState.HEAT : C.TargetHeatingCoolingState.COOL);
      svc.updateCharacteristic(C.CurrentHeatingCoolingState, curSt);
      svc.updateCharacteristic(C.TargetHeatingCoolingState, tgtSt);
      svc.updateCharacteristic(C.CurrentTemperature, dev.currentTemp || 21);
      svc.updateCharacteristic(C.TargetTemperature, dev.targetTemp || 21);
    } else if (dev.kind === 'fan') {
      svc.updateCharacteristic(C.Active, dev.active ? 1 : 0);
      svc.updateCharacteristic(C.RotationSpeed, dev.speed || 0);
    } else if (dev.kind === 'sprinkler') {
      svc.updateCharacteristic(C.Active, dev.active ? 1 : 0);
      svc.updateCharacteristic(C.InUse, dev.active ? 1 : 0);
    } else if (dev.kind === 'humidifier') {
      svc.getCharacteristic(C.Active).onSet((v) => pushPatch({ active: Boolean(v) }));
      if (C.RelativeHumidityHumidifierThreshold) {
        svc.getCharacteristic(C.RelativeHumidityHumidifierThreshold).onSet((v) => pushPatch({ humidity: Number(v), active: Number(v) > 0 }));
      }
    } else if (dev.kind === 'media') {
      svc.getCharacteristic(C.On).onSet((v) => pushPatch({ on: Boolean(v) }));
    } else if (dev.kind === 'humidifier') {
      svc.updateCharacteristic(C.Active, dev.active ? 1 : 0);
      svc.updateCharacteristic(C.CurrentHumidifierDehumidifierState, dev.active ? C.CurrentHumidifierDehumidifierState.HUMIDIFYING : C.CurrentHumidifierDehumidifierState.INACTIVE);
      svc.updateCharacteristic(C.TargetHumidifierDehumidifierState, C.TargetHumidifierDehumidifierState.HUMIDIFIER);
      svc.updateCharacteristic(C.CurrentRelativeHumidity, dev.humidity || 50);
      if (C.RelativeHumidityHumidifierThreshold) svc.updateCharacteristic(C.RelativeHumidityHumidifierThreshold, dev.humidity || 55);
    } else if (dev.kind === 'media') {
      svc.updateCharacteristic(C.On, Boolean(dev.on));
    } else if (dev.kind === 'purifier') {
      svc.updateCharacteristic(C.Active, dev.active ? 1 : 0);
      svc.updateCharacteristic(C.CurrentAirPurifierState, dev.active ? C.CurrentAirPurifierState.PURIFYING_AIR : C.CurrentAirPurifierState.INACTIVE);
      svc.updateCharacteristic(C.TargetAirPurifierState, dev.autoMode ? C.TargetAirPurifierState.AUTO : C.TargetAirPurifierState.MANUAL);
      svc.updateCharacteristic(C.RotationSpeed, dev.speed || 0);
    } else if (dev.kind === 'lock') {
      const st = dev.locked ? C.LockCurrentState.SECURED : C.LockCurrentState.UNSECURED;
      svc.updateCharacteristic(C.LockCurrentState, st);
      svc.updateCharacteristic(C.LockTargetState, st);
    } else if (dev.kind === 'occupancy') {
      svc.updateCharacteristic(C.OccupancyDetected, dev.detected ? C.OccupancyDetected.OCCUPANCY_DETECTED : C.OccupancyDetected.OCCUPANCY_NOT_DETECTED);
    } else if (dev.kind === 'motion') {
      svc.updateCharacteristic(C.MotionDetected, Boolean(dev.detected));
    } else if (dev.kind === 'outlet') {
      svc.updateCharacteristic(C.On, Boolean(dev.on));
      svc.updateCharacteristic(C.OutletInUse, Boolean(dev.on));
    } else if (dev.kind === 'security') {
      const code = Number(dev.stateCode ?? 3);
      svc.updateCharacteristic(C.SecuritySystemCurrentState, code);
      svc.updateCharacteristic(C.SecuritySystemTargetState, code);
    } else if (dev.kind === 'cct_light') {
      svc.updateCharacteristic(C.On, Boolean(dev.on));
      svc.updateCharacteristic(C.Brightness, dev.bri || 0);
      svc.updateCharacteristic(C.ColorTemperature, Math.max(153, Math.min(370, dev.ct || 280)));
    } else if (dev.kind === 'rgb_light') {
      svc.updateCharacteristic(C.On, Boolean(dev.on));
      svc.updateCharacteristic(C.Brightness, dev.bri || 0);
      svc.updateCharacteristic(C.Hue, dev.hue || 0);
      svc.updateCharacteristic(C.Saturation, dev.sat || 0);
    } else {
      svc.updateCharacteristic(C.On, Boolean(dev.on));
    }
  }
}
