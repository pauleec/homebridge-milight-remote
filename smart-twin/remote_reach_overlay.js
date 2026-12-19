/* [MLRS_REMOTE_REACH_AND_RESPONSIVE_V2]
 * - Strict platform isolation: HB-only inside Homebridge; HA-only when ?platform=ha or :8123
 * - Exact .crys-tile targeting across :8588 (20 tiles), :8589 (21 tiles), and :8590 (26 tiles)
 * - Responsive stacked layout for BOTH .app (:8588) and .layout (:8589 / :8590), compact mobile .top-bar, and auto-minimized #remDock on phones
 */
;(function installMlrsReachV2(global) {
  if (!global || global.__mlrsReachV2 || typeof document === "undefined") return;
  global.__mlrsReachV2 = true;

  const params = new URLSearchParams(global.location.search || "");
  const isHa = params.get("platform") === "ha" || global.location.port === "8123" || /milight_remote_studio/i.test(global.location.pathname || "");
  const PLATFORM = isHa ? "ha" : "hb";

  const oldStyle = document.getElementById("mlrs-reach-responsive-css");
  if (oldStyle) oldStyle.remove();

  const style = document.createElement("style");
  style.id = "mlrs-reach-responsive-css";
  style.textContent = `
    .mlrs-reach-row {
      display: flex; align-items: center; justify-content: flex-start; margin-top: 1px;
    }
    .mlrs-reach-pill {
      display: inline-flex; align-items: center; gap: 3px;
      font-size: 8.3px; font-weight: 700; line-height: 1.15;
      padding: 1.5px 5.5px; border-radius: 999px;
      letter-spacing: 0.01em; white-space: nowrap; max-width: 100%; overflow: hidden; text-overflow: ellipsis;
    }
    .mlrs-reach-full   { background: rgba(16,185,129,0.15); color: #047857; border: 1px solid rgba(16,185,129,0.36); }
    .mlrs-reach-tap    { background: rgba(14,165,233,0.15); color: #0369a1; border: 1px solid rgba(14,165,233,0.36); }
    .mlrs-reach-pin    { background: rgba(245,158,11,0.16); color: #b45309; border: 1px solid rgba(245,158,11,0.40); }
    .mlrs-reach-media  { background: rgba(168,85,247,0.15); color: #7e22ce; border: 1px solid rgba(168,85,247,0.36); }
    .mlrs-reach-sensor { background: rgba(100,116,139,0.14); color: #475569; border: 1px solid rgba(100,116,139,0.30); }
    body.dark .mlrs-reach-full   { color: #6ee7b7; background: rgba(16,185,129,0.22); }
    body.dark .mlrs-reach-tap    { color: #7dd3fc; background: rgba(14,165,233,0.22); }
    body.dark .mlrs-reach-pin    { color: #fcd34d; background: rgba(245,158,11,0.22); }
    body.dark .mlrs-reach-media  { color: #d8b4fe; background: rgba(168,85,247,0.22); }
    body.dark .mlrs-reach-sensor { color: #cbd5e1; background: rgba(100,116,139,0.24); }

    /* Allow #devGrid cards a few extra px for the reach badge without clipping */
    #devGrid.grid { grid-auto-rows: minmax(54px, 1fr) !important; }

    .mlrs-eco-trigger {
      display: inline-flex; align-items: center; gap: 5px;
      padding: 4px 10px; border-radius: 999px; font-size: 11px; font-weight: 700;
      background: linear-gradient(135deg, #0f172a, #1e293b); color: #f8fafc;
      border: 1px solid rgba(56,189,248,0.55); cursor: pointer; white-space: nowrap; flex-shrink: 0;
    }
    .mlrs-eco-modal-bg {
      position: fixed; inset: 0; z-index: 99990; background: rgba(15,23,42,0.62);
      backdrop-filter: blur(4px); display: flex; align-items: center; justify-content: center; padding: 12px;
    }
    .mlrs-eco-modal {
      background: #ffffff; color: #0f172a; width: min(920px, 96vw); max-height: 88vh;
      border-radius: 16px; border: 1px solid #cbd5e1; box-shadow: 0 24px 60px rgba(15,23,42,0.32);
      display: flex; flex-direction: column; overflow: hidden; font-family: system-ui, -apple-system, sans-serif;
    }
    .mlrs-eco-hdr {
      padding: 13px 16px; background: #0f172a; color: #f8fafc;
      display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
    }
    .mlrs-eco-tabs {
      display: flex; gap: 6px; padding: 9px 14px; background: #f1f5f9;
      border-bottom: 1px solid #e2e8f0; overflow-x: auto;
    }
    .mlrs-eco-tab {
      padding: 5px 11px; border-radius: 999px; font-size: 11.5px; font-weight: 700;
      border: 1px solid #cbd5e1; background: #ffffff; color: #334155; cursor: pointer; white-space: nowrap;
    }
    .mlrs-eco-tab.active { background: #0284c7; color: #ffffff; border-color: #0284c7; }
    .mlrs-eco-body { padding: 13px 16px; overflow-y: auto; display: flex; flex-direction: column; gap: 10px; }
    .mlrs-eco-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 8px; }
    .mlrs-eco-card {
      border: 1px solid #e2e8f0; border-radius: 11px; padding: 9px 11px; background: #f8fafc;
      display: flex; flex-direction: column; gap: 4px;
    }

    /* === TABLET (<=1024px) & MOBILE (<=640px) STACKED 3D + DECK LAYOUT FOR .app AND .layout === */
    @media (max-width: 1024px) {
      html, body { height: auto !important; min-height: 100% !important; overflow-y: auto !important; overflow-x: hidden !important; }
      header, .top-bar {
        height: auto !important; min-height: 44px !important;
        display: flex !important; flex-wrap: nowrap !important;
        overflow-x: auto !important; overflow-y: hidden !important;
        padding: 6px 10px !important; gap: 6px !important;
        scrollbar-width: none;
      }
      header::-webkit-scrollbar, .top-bar::-webkit-scrollbar { display: none; }
      header > div, .top-bar > div { display: flex !important; flex-wrap: nowrap !important; gap: 5px !important; flex-shrink: 0 !important; }
      .app, .layout {
        display: flex !important; flex-direction: column !important;
        grid-template-columns: 1fr !important;
        height: auto !important; width: 100% !important; max-width: 100vw !important;
      }
      #vp, .app > #vp, .layout > #vp {
        width: 100% !important; height: 50vh !important; min-height: 330px !important; max-height: 480px !important;
        flex: none !important; position: relative !important;
      }
      aside, .app > aside, .layout > aside {
        display: flex !important; width: 100% !important; max-width: 100vw !important;
        height: auto !important; max-height: none !important;
        border-left: none !important; border-top: 1px solid var(--bdr, #cbd5e1) !important;
        overflow: visible !important; padding: 8px !important;
      }
      aside .deck { height: auto !important; overflow: visible !important; }
      #devGrid.grid { overflow: visible !important; grid-auto-rows: auto !important; flex: none !important; }
      #remDock {
        max-width: min(260px, 46vw) !important; max-height: 44vh !important; overflow-y: auto !important;
      }
    }
    @media (max-width: 640px) {
      #vp, .app > #vp, .layout > #vp {
        height: 42vh !important; min-height: 255px !important;
      }
      .hud, .hud-right {
        max-width: calc(100vw - 20px) !important; overflow-x: auto !important; flex-wrap: nowrap !important;
      }
      .hud-right { top: 46px !important; left: 10px !important; right: auto !important; }
      /* Collapse #remDock into a neat corner pill on 390px phone screens so the 3D house is clear! */
      #remDock.mlrs-dock-compact #remDockBody,
      #remDock.mlrs-dock-compact #rdZones,
      #remDock.mlrs-dock-compact #rdTabs,
      #remDock.mlrs-dock-compact #rdTargetHint,
      #remDock.mlrs-dock-compact #rdLiveReadout {
        display: none !important;
      }
      #remDock.mlrs-dock-compact {
        width: auto !important; max-width: 215px !important; padding: 5px 8px !important;
        top: auto !important; bottom: 8px !important; left: 8px !important;
      }
      #coachCard { display: none !important; }
      #popCard, #gadgetPopCard {
        left: 8px !important; right: 8px !important; width: auto !important; bottom: 8px !important;
      }
    }
  `;
  document.head.appendChild(style);

  function classifyReach(text) {
    const t = String(text || "").toLowerCase();
    if (/camera|doorbell|webrtc|rtsp|camerastream/.test(t)) {
      return PLATFORM === "ha"
        ? { cls: "mlrs-reach-media", label: "📸 Snapshot / PiP", tip: "MiBoxer button triggers camera snapshot or PiP; live stream uses media plane" }
        : { cls: "mlrs-reach-media", label: "📸 Stream / Chime Only", tip: "WebRTC / HomeKit Secure Video stream & chime event (not a state toggle)" };
    }
    if (/occupancy|motion|contact|leak|smoke|carbon|co alarm|co sensor|temp sensor|climate sensor|temperaturesensor|humiditysensor|humidity sensor|lux|daylight|hps1|pir1|radar/.test(t)) {
      return PLATFORM === "ha"
        ? { cls: "mlrs-reach-sensor", label: "📊 Sensor (Rule If)", tip: "Read-only telemetry usable as a condition in MiBoxer remote rules" }
        : { cls: "mlrs-reach-sensor", label: "📊 Sensor Telemetry", tip: "Read-only HomeKit sensor telemetry; not actuatable by remote" };
    }
    if (/deadbolt|smart lock|lockmechanism|security system|security panel|securitysystem/.test(t)) {
      return PLATFORM === "ha"
        ? { cls: "mlrs-reach-pin", label: "🔒 Multi-Tap (PIN)", tip: "Direct Lock/Arm via MiBoxer pad; Unlock/Disarm obeys PIN policy" }
        : { cls: "mlrs-reach-pin", label: "🔒 Tap · PIN-Gated", tip: "Lock/Arm via remote tap; Unlock/Disarm gated by security confirmation" };
    }
    if (/light|rgb|cct|dimmer|curtain|blind|windowcovering|shade|fan|purifier|humidifier|thermostat|split ac|heatercooler|climate|television|oled tv|media|speaker/.test(t)) {
      return { cls: "mlrs-reach-full", label: "🎛️ Tap + Slider", tip: "Full MiBoxer button tap + capacitive slider control" };
    }
    return { cls: "mlrs-reach-tap", label: "🔘 Multi-Tap", tip: "Controllable via Single, Double, or Hold press on MiBoxer remote" };
  }

  function decorateTiles() {
    const tiles = document.querySelectorAll(".crys-tile");
    tiles.forEach((tile) => {
      if (tile.querySelector(".mlrs-reach-pill")) return;
      const info = classifyReach(tile.textContent || "");
      const row = document.createElement("div");
      row.className = "mlrs-reach-row";
      const pill = document.createElement("span");
      pill.className = "mlrs-reach-pill " + info.cls;
      pill.title = info.tip;
      pill.textContent = info.label;
      row.appendChild(pill);
      const bar = tile.querySelector(".crys-bar");
      if (bar) tile.insertBefore(row, bar);
      else tile.appendChild(row);
    });
  }

  const ECOSYSTEMS = PLATFORM === "hb" ? {
    ash: {
      name: "Amazon Alexa (21 Types)",
      summary: "Via Homebridge Alexa Duplex (-I mode), MiBoxer 2.4 GHz panels directly control actuatable Alexa-bridged accessories while clearly separating WebRTC cameras and passive sensors.",
      items: [
        ["Lights, Dimmers, RGB & Kelvin CCT", "mlrs-reach-full", "🎛️ Tap + Slider", "Direct brightness, CCT & color scrubbing from MiBoxer B-series / FUT089 sliders"],
        ["Blinds, Fans, Purifiers & Thermostats", "mlrs-reach-full", "🎛️ Tap + Slider", "Cover %, fan speed %, and target temperature slider control"],
        ["Plugs, Switches, Garage, Gate & Valves", "mlrs-reach-tap", "🔘 Multi-Tap", "Single / Double / Long press mapped in Homebridge Studio"],
        ["Smart Deadbolts & Security Panels", "mlrs-reach-pin", "🔒 Tap · PIN-Gated", "Lock & Arm supported; Unlock/Disarm gated by Amazon & Apple security policy"],
        ["Driveway Cameras & Video Doorbells", "mlrs-reach-media", "📸 Stream / Chime Only", "WebRTC / HKSV video session & chime triggers (not state-duplex)"],
        ["Motion, Occupancy, Contact, Smoke & Temp", "mlrs-reach-sensor", "📊 Sensor Telemetry", "Unidirectional status telemetry"]
      ]
    },
    gsh: {
      name: "Google Smart Home (25 Types)",
      summary: "Via Homebridge GSH (-I mode), MiBoxer remotes actuate 18 controllable Google Home accessory classes locally on the Homebridge bus.",
      items: [
        ["Lights, Blinds, Split AC, Thermostat & TV", "mlrs-reach-full", "🎛️ Tap + Slider", "Continuous capacitive slider + multi-tap control over local HAP"],
        ["Outlets, Motorized Doors/Windows & Faucets", "mlrs-reach-tap", "🔘 Multi-Tap", "1-tap open/close/toggle bindings with zero-loop protection"],
        ["Smart Deadbolt & Security Panel", "mlrs-reach-pin", "🔒 Tap · PIN-Gated", "Lock/Arm via remote tap; Unlock/Disarm obeys security confirmation"],
        ["Nest Doorbell & Driveway Camera", "mlrs-reach-media", "📸 Stream / Chime Only", "WebRTC video stream & doorbell press alerts only"],
        ["Nest Protect Smoke/CO, Leak & Presence", "mlrs-reach-sensor", "📊 Sensor Telemetry", "Read-only safety & room telemetry"]
      ]
    },
    tuya: {
      name: "Tuya Smart",
      summary: "Accessories bridged via Homebridge-Tuya (-I mode) appear directly in MiBoxer Smart Home Studio so battery wall panels control Tuya motors & relays with zero mains wiring.",
      items: [
        ["Tuya Curtain Motors & Tubular Shades", "mlrs-reach-full", "🎛️ Tap + Slider", "Scrub curtain open % directly from MiBoxer touch sliders"],
        ["Tuya Ceiling Fans, Dimmers & Split AC", "mlrs-reach-full", "🎛️ Tap + Slider", "Direct speed/dimmer slider + multi-tap power/mode"],
        ["Tuya In-Wall Relays, Breakers & Fingerbots", "mlrs-reach-tap", "🔘 Multi-Tap", "Wireless 2.4 GHz wall switch for hidden Tuya micro-relays"],
        ["Tuya IR Blaster Momentary Scenes", "mlrs-reach-tap", "🔘 Multi-Tap", "Trigger exposed Homebridge scene switches"],
        ["Tuya PTZ Cameras & Doorbells", "mlrs-reach-media", "📸 Stream Only", "Video stream plane only"]
      ]
    },
    matter: {
      name: "Matter & Thread",
      summary: "In Apple Home setups, Matter devices paired to HomePod / Apple TV are reached via MiBoxer's exposed HomeKit Programmable Switches (or directly via HAP when bridged through a Homebridge Matter plugin).",
      items: [
        ["Matter-over-Thread Lights & Shades (Apple Hub)", "mlrs-reach-tap", "🔘 HomeKit Switch / Proxy", "Bind Single/Double/Long press in Apple Home or use Virtual Proxy Dimmer"],
        ["Matter Accessories via Homebridge Plugin", "mlrs-reach-full", "🎛️ Tap + Slider", "Direct HAP slider & multi-tap control on Homebridge (-I mode)"],
        ["Matter Smart Plugs & On/Off Relays", "mlrs-reach-tap", "🔘 Multi-Tap", "Local LAN trigger via HomeKit Programmable Switch"],
        ["Matter Smart Locks", "mlrs-reach-pin", "🔒 HomeKit Security", "Lock via HomeKit scene; Unlock requires personal device confirmation"],
        ["Matter Contact, Occupancy & Lux Sensors", "mlrs-reach-sensor", "📊 Sensor Telemetry", "Apple Home automation conditions"]
      ]
    },
    zigbee: {
      name: "Zigbee (Zigbee2MQTT)",
      summary: "Paired with Homebridge-Z2M (-I mode), MiBoxer 2.4 GHz glass panels act as instant local room controllers across your Zigbee mesh.",
      items: [
        ["Zigbee Light Groups, Shades & TRV Valves", "mlrs-reach-full", "🎛️ Tap + Slider", "Local LAN slider & button control with sub-50ms latency"],
        ["Zigbee Micro-Relays, Plugs & Garage Modules", "mlrs-reach-tap", "🔘 Multi-Tap", "Mount a battery B4/B8 panel anywhere without pulling neutral wires"],
        ["Zigbee Door, Water Leak & mmWave Sensors", "mlrs-reach-sensor", "📊 Sensor Telemetry", "Read-only sensor telemetry"]
      ]
    }
  } : {
    ash: {
      name: "Amazon Alexa (21 Types)",
      summary: "Folded into Home Assistant via MiLight Remote Studio, controllable Alexa endpoints map directly onto native service calls and capacitive sliders.",
      items: [
        ["Lights, Blinds, Fans, Purifiers & Thermostats", "mlrs-reach-full", "🎛️ Tap + Slider", "Direct service + continuous slider scrubbing"],
        ["Plugs, Switches, Garage, Gate & Irrigation", "mlrs-reach-tap", "🔘 Multi-Tap", "Single / Double / Long press automation rules"],
        ["Smart Locks & Security Panels", "mlrs-reach-pin", "🔒 Multi-Tap (PIN)", "Direct Lock/Arm; Unlock/Disarm obeys Amazon PIN policy"],
        ["Cameras & Video Doorbells", "mlrs-reach-media", "📸 Snapshot / PiP", "Trigger snapshot or stream popup"],
        ["Motion, Contact, Smoke, CO & Climate Sensors", "mlrs-reach-sensor", "📊 Sensor (Rule If)", "Usable as state conditions in button rules"]
      ]
    },
    gsh: {
      name: "Google Smart Home (25 Types)",
      summary: "Google ecosystem devices integrated into Home Assistant gain direct 2.4 GHz physical wall-panel actuation.",
      items: [
        ["Lights, Blinds, AC, Humidifier & TV Volume", "mlrs-reach-full", "🎛️ Tap + Slider", "Full button + capacitive slider mapping"],
        ["Outlets, Doors, Gates, Valves & Sprinklers", "mlrs-reach-tap", "🔘 Multi-Tap", "Direct toggle and open/close triggers"],
        ["Locks & Security Systems", "mlrs-reach-pin", "🔒 Multi-Tap (Code)", "Direct Lock/Arm; code-gated Disarm/Unlock"],
        ["Nest Cameras & Doorbells", "mlrs-reach-media", "📸 Snapshot / PiP", "Media stream endpoint"],
        ["Presence, Smoke, CO & Leak Sensors", "mlrs-reach-sensor", "📊 Sensor (Rule If)", "Rule condition inputs"]
      ]
    },
    tuya: {
      name: "Tuya / LocalTuya",
      summary: "Every Tuya or LocalTuya entity in Home Assistant can be driven directly by any MiBoxer remote pad or slider.",
      items: [
        ["Tuya Curtain Tracks, Blinds & Ceiling Fans", "mlrs-reach-full", "🎛️ Tap + Slider", "Direct cover.set_cover_position & fan.set_percentage"],
        ["Tuya Split AC, Heaters & Dehumidifiers", "mlrs-reach-full", "🎛️ Tap + Slider", "Temperature slider scrubbing + mode cycle taps"],
        ["Tuya Switches, Breakers, Valves & IR Scenes", "mlrs-reach-tap", "🔘 Multi-Tap", "Instant local service execution"]
      ]
    },
    matter: {
      name: "Matter & Thread",
      summary: "python-matter-server places Matter-over-Thread devices natively on the Home Assistant bus for 100% local MiBoxer slider and button control.",
      items: [
        ["Matter Lights, Shades & Thermostats", "mlrs-reach-full", "🎛️ Tap + Slider", "100% local brightness, Kelvin, cover %, and setpoint control"],
        ["Matter Plugs, Relays & Appliances", "mlrs-reach-tap", "🔘 Multi-Tap", "Zero-cloud local Matter actuation"],
        ["Matter Door Locks", "mlrs-reach-pin", "🔒 Multi-Tap (Policy)", "Direct lock service calls"]
      ]
    },
    zigbee: {
      name: "Zigbee (ZHA & Z2M)",
      summary: "Use any battery MiBoxer glass wall panel as a multi-room switch for ZHA and Zigbee2MQTT entities.",
      items: [
        ["Zigbee Light Groups, Shades & TRVs", "mlrs-reach-full", "🎛️ Tap + Slider", "Smooth capacitive slider mapping"],
        ["Zigbee Relays, Plugs & Garage Modules", "mlrs-reach-tap", "🔘 Multi-Tap", "Single, Double & Hold gestures per zone"]
      ]
    }
  };

  function openEcosystemModal(initialKey) {
    const existing = document.querySelector(".mlrs-eco-modal-bg");
    if (existing) existing.remove();
    let activeKey = ECOSYSTEMS[initialKey] ? initialKey : "tuya";
    const bg = document.createElement("div");
    bg.className = "mlrs-eco-modal-bg";
    const platformTitle = PLATFORM === "ha"
      ? "MiBoxer 2.4 GHz Remote Reach — Home Assistant Ecosystems"
      : "MiBoxer 2.4 GHz Remote Reach — Homebridge & Apple Home Ecosystems";

    function render() {
      const cur = ECOSYSTEMS[activeKey];
      bg.innerHTML = `
        <div class="mlrs-eco-modal" role="dialog" aria-modal="true">
          <div class="mlrs-eco-hdr">
            <div>
              <div style="font-size:14.5px;font-weight:800;">📡 ${platformTitle}</div>
              <div style="font-size:11px;color:#94a3b8;margin-top:2px;">Exact device classes controllable by physical &amp; virtual MiBoxer remotes</div>
            </div>
            <button type="button" id="mlrsEcoCloseBtn" style="background:#1e293b;color:#f8fafc;border:1px solid #475569;border-radius:8px;padding:4px 10px;cursor:pointer;font-weight:700;">✕ Close</button>
          </div>
          <div class="mlrs-eco-tabs">
            ${Object.entries(ECOSYSTEMS).map(([k, v]) =>
              `<button type="button" class="mlrs-eco-tab ${k === activeKey ? "active" : ""}" data-eco="${k}">${v.name}</button>`
            ).join("")}
          </div>
          <div class="mlrs-eco-body">
            <div style="font-size:12px;color:#334155;background:#f0f9ff;border:1px solid #bae6fd;padding:8px 11px;border-radius:9px;line-height:1.45;">
              <strong>Architecture Reach:</strong> ${cur.summary}
            </div>
            <div class="mlrs-eco-grid">
              ${cur.items.map(([title, cls, pill, desc]) => `
                <div class="mlrs-eco-card">
                  <div style="font-size:12px;font-weight:700;color:#0f172a;">${title}</div>
                  <div><span class="mlrs-reach-pill ${cls}">${pill}</span></div>
                  <div style="font-size:10.8px;color:#475569;line-height:1.36;margin-top:2px;">${desc}</div>
                </div>
              `).join("")}
            </div>
          </div>
        </div>
      `;
      bg.querySelector("#mlrsEcoCloseBtn").onclick = () => bg.remove();
      bg.querySelectorAll(".mlrs-eco-tab").forEach((b) => {
        b.onclick = () => { activeKey = b.getAttribute("data-eco"); render(); };
      });
    }
    bg.addEventListener("click", (e) => { if (e.target === bg) bg.remove(); });
    render();
    document.body.appendChild(bg);
  }
  global.openMlrsEcosystemReach = openEcosystemModal;

  function syncMobileDockAndResize(ev) {
    if (ev && global.__mlrsInResize) return;
    const remDock = document.getElementById("remDock");
    if (remDock) {
      if (global.innerWidth <= 640) {
        if (!remDock.dataset.mobInit) {
          remDock.dataset.mobInit = "1";
          remDock.classList.add("mlrs-dock-compact");
          const minBtn = document.getElementById("btnMinDock");
          if (minBtn) {
            minBtn.addEventListener("click", () => {
              remDock.classList.toggle("mlrs-dock-compact");
            });
          }
          remDock.addEventListener("click", (e) => {
            if (remDock.classList.contains("mlrs-dock-compact") && e.target.id !== "btnMinDock") {
              remDock.classList.remove("mlrs-dock-compact");
            }
          });
        }
      } else {
        remDock.classList.remove("mlrs-dock-compact");
      }
    }
    if (!global.__mlrsInResize) { global.__mlrsInResize = true; try { global.dispatchEvent(new Event("resize")); } catch (_) {} finally { global.__mlrsInResize = false; } }
  }

  function boot() {
    const oldBtn = document.getElementById("mlrsEcoReachBtn");
    if (!oldBtn) {
      const hdr = document.querySelector("header, .top-bar");
      if (hdr) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.id = "mlrsEcoReachBtn";
        btn.className = "mlrs-eco-trigger";
        btn.innerHTML = "📡 Remote Reach: ASH · GSH · Tuya · Matter · Zigbee";
        btn.onclick = () => openEcosystemModal(
          global.location.port === "8589" ? "ash" : (global.location.port === "8590" ? "gsh" : "tuya")
        );
        hdr.appendChild(btn);
      }
    }
    syncMobileDockAndResize();
    setTimeout(syncMobileDockAndResize, 300);
    setTimeout(syncMobileDockAndResize, 900);
    global.addEventListener("resize", syncMobileDockAndResize);

    decorateTiles();
    setTimeout(decorateTiles, 500);
    setTimeout(decorateTiles, 1500);
    const grid = document.getElementById("devGrid") || document.querySelector("aside") || document.body;
    let t = null;
    new MutationObserver(() => {
      if (t) return;
      t = setTimeout(() => { t = null; decorateTiles(); }, 120);
    }).observe(grid, { childList: true, subtree: true });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})(typeof window !== "undefined" ? window : globalThis);