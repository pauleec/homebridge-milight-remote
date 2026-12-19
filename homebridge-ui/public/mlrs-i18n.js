/* MiLight Remote Studio - Zero-Dependency Bilingual Runtime (en / zh-CN) */
(function () {
  if (window.MLRS_HB_I18N_LOADED) return;
  window.MLRS_HB_I18N_LOADED = true;

  const STORAGE_KEY = "mlrs_ui_lang_v1";
  const DICTS = {
    en: {"_meta":{"language":"English","code":"en","direction":"ltr"},"exact":{"Homebridge Milight Remote":"Homebridge Milight Remote","CLOSE":"CLOSE","Close":"Close","SAVE":"SAVE","Save":"Save","GUIDED TIP 1 OF 6":"GUIDED TIP 1 OF 6","GUIDED TIP 2 OF 6":"GUIDED TIP 2 OF 6","GUIDED TIP 3 OF 6":"GUIDED TIP 3 OF 6","GUIDED TIP 4 OF 6":"GUIDED TIP 4 OF 6","GUIDED TIP 5 OF 6":"GUIDED TIP 5 OF 6","GUIDED TIP 6 OF 6":"GUIDED TIP 6 OF 6","1. Live Remotes & Peel-Back Stencil X-Ray":"1. Live Remotes & Peel-Back Stencil X-Ray","Physical 2.4 GHz presses flash Green (RF) and UI clicks flash Amber. Click Peel Back Stencil to reveal the bare physical panel paired underneath!":"Physical 2.4 GHz presses flash Green (RF) and UI clicks flash Amber. Click Peel Back Stencil to reveal the bare physical panel paired underneath!","2. 3D Sandbox Virtual Device Mapper":"2. 3D Sandbox Virtual Device Mapper","3. Real-World Homebridge & HA Action Plumbing":"3. Real-World Homebridge & HA Action Plumbing","4. Interactive Multi-Zone 3D Smart Home Twin":"4. Interactive Multi-Zone 3D Smart Home Twin","5. 1:1 Millimeter Stencil Studio & Print Export":"5. 1:1 Millimeter Stencil Studio & Print Export","6. Dual-Radio Hub & Child Bridge Isolation":"6. Dual-Radio Hub & Child Bridge Isolation","◀ Prev":"◀ Prev","Prev":"Prev","Next ▶":"Next ▶","Next":"Next","✕ Hide":"✕ Hide","Hide":"Hide","Finish ✓":"Finish ✓","🎨 Peel Back Stencil (55%)":"🎨 Peel Back Stencil (55%)","Peel Back Stencil (55%)":"Peel Back Stencil (55%)","2. 3D Sandbox Mapper":"2. 3D Sandbox Mapper","🎨 2. 3D Sandbox Mapper":"🎨 2. 3D Sandbox Mapper","3. Real-World Mapper":"3. Real-World Mapper","⚡ 3. Real-World Mapper":"⚡ 3. Real-World Mapper","4. 3D Smart Home":"4. 3D Smart Home","🏠 4. 3D Smart Home":"🏠 4. 3D Smart Home","5. Connection Settings":"5. Connection Settings","⚙️ 5. Connection Settings":"⚙️ 5. Connection Settings","🔄 SYNC HUB REMOTES":"🔄 SYNC HUB REMOTES","SYNC HUB REMOTES":"SYNC HUB REMOTES","HUB #/REMOTES ↗":"HUB #/REMOTES ↗","🎨 STENCIL STUDIO":"🎨 STENCIL STUDIO","STENCIL STUDIO":"STENCIL STUDIO","↔ STANDARD WIDTH":"↔ STANDARD WIDTH","STANDARD WIDTH":"STANDARD WIDTH","↔ FULL WIDTH":"↔ FULL WIDTH","FULL WIDTH":"FULL WIDTH","Pop Out Fullscreen 3D (:8588) ↗":"Pop Out Fullscreen 3D (:8588) ↗","Green = Physical Remote RF":"Green = Physical Remote RF","Amber = Plugin UI Click":"Amber = Plugin UI Click","Listening to Dual-Radio Hub...":"Listening to Dual-Radio Hub...","Connected to MQTT & Hub":"Connected to MQTT & Hub","Real-World Button → Action Plumbing":"Real-World Button → Action Plumbing","Route physical remote buttons/sliders to real Homebridge accessories, MQTT, Webhooks, or Home Assistant.":"Route physical remote buttons/sliders to real Homebridge accessories, MQTT, Webhooks, or Home Assistant.","🎯 LEARN PHYSICAL REMOTE BUTTON":"🎯 LEARN PHYSICAL REMOTE BUTTON","LEARN PHYSICAL REMOTE BUTTON":"LEARN PHYSICAL REMOTE BUTTON","Listening... Press any physical remote button!":"Listening... Press any physical remote button!","1. When Remote":"1. When Remote","Any Configured Remote (*)":"Any Configured Remote (*)","2. On Zone":"2. On Zone","All Zones (*)":"All Zones (*)","Zone 0 (Master)":"Zone 0 (Master)","Zone 1":"Zone 1","Zone 2":"Zone 2","Zone 3":"Zone 3","Zone 4":"Zone 4","Zone 5":"Zone 5","Zone 6":"Zone 6","Zone 7":"Zone 7","Zone 8":"Zone 8","3. Sends Button / Slider":"3. Sends Button / Slider","ON (Short Press)":"ON (Short Press)","OFF (Short Press)":"OFF (Short Press)","Toggle / Any ON-OFF":"Toggle / Any ON-OFF","Double Tap (2x)":"Double Tap (2x)","Triple Tap (3x)":"Triple Tap (3x)","Long Hold":"Long Hold","Brightness Slider":"Brightness Slider","Color Wheel (Hue)":"Color Wheel (Hue)","Color Temp (CCT)":"Color Temp (CCT)","4. Target Integration Type":"4. Target Integration Type","🏠 Real Homebridge Device":"🏠 Real Homebridge Device","Real Homebridge Device":"Real Homebridge Device","MQTT Publish":"MQTT Publish","HTTP Webhook":"HTTP Webhook","Home Assistant Service":"Home Assistant Service","Rule Label":"Rule Label","e.g. B8 Zone 2 -> Open Patio Blind":"e.g. B8 Zone 2 -> Open Patio Blind","Behavior":"Behavior","Auto-Follow Remote":"Auto-Follow Remote","Toggle On/Off":"Toggle On/Off","Turn On / Open":"Turn On / Open","Turn Off / Close":"Turn Off / Close","+ SAVE REAL-WORLD RULE":"+ SAVE REAL-WORLD RULE","SAVE REAL-WORLD RULE":"SAVE REAL-WORLD RULE","▶ TEST":"▶ TEST","TEST":"TEST","DELETE":"DELETE","Delete":"Delete","Configured Remotes & Wall Panels":"Configured Remotes & Wall Panels","3D Virtual Smart Home Twin":"3D Virtual Smart Home Twin","Expose 3D Sandbox Accessories to HomeKit":"Expose 3D Sandbox Accessories to HomeKit","Keep disabled on production bridges or isolate inside a dedicated Child Bridge so virtual 3D devices do not clutter Apple Home or Alexa.":"Keep disabled on production bridges or isolate inside a dedicated Child Bridge so virtual 3D devices do not clutter Apple Home or Alexa.","MiLight Hub HTTP URL":"MiLight Hub HTTP URL","MQTT Broker URL":"MQTT Broker URL","MQTT Username":"MQTT Username","MQTT Password":"MQTT Password","Test Connection":"Test Connection"},"patterns":[]},
    "zh-CN": {"_meta":{"language":"Simplified Chinese (简体中文)","code":"zh-CN","direction":"ltr"},"exact":{"Homebridge Milight Remote":"Homebridge MiLight 遥控与面板工坊","CLOSE":"关闭","Close":"关闭","SAVE":"保存","Save":"保存","GUIDED TIP 1 OF 6":"功能导览 第 1 / 6 步","GUIDED TIP 2 OF 6":"功能导览 第 2 / 6 步","GUIDED TIP 3 OF 6":"功能导览 第 3 / 6 步","GUIDED TIP 4 OF 6":"功能导览 第 4 / 6 步","GUIDED TIP 5 OF 6":"功能导览 第 5 / 6 步","GUIDED TIP 6 OF 6":"功能导览 第 6 / 6 步","1. Live Remotes & Peel-Back Stencil X-Ray":"1. 实时遥控与掀角贴膜 X 光透视","Physical 2.4 GHz presses flash Green (RF) and UI clicks flash Amber. Click Peel Back Stencil to reveal the bare physical panel paired underneath!":"实体 2.4 GHz 按键闪绿光 (RF)，界面点击闪橙光。点击“掀开定制贴膜”即可透视下方配对的原厂裸面板！","2. 3D Sandbox Virtual Device Mapper":"2. 3D 沙盒虚拟设备映射器","3. Real-World Homebridge & HA Action Plumbing":"3. 真实 Homebridge 与 HA 动作联动","4. Interactive Multi-Zone 3D Smart Home Twin":"4. 多分区 3D 智能家居数字孪生","5. 1:1 Millimeter Stencil Studio & Print Export":"5. 1:1 毫米级面板贴膜工坊与打印导出","6. Dual-Radio Hub & Child Bridge Isolation":"6. 双射频网关与子桥接隔离配置","◀ Prev":"◀ 上一步","Prev":"上一步","Next ▶":"下一步 ▶","Next":"下一步","✕ Hide":"✕ 隐藏导览","Hide":"隐藏导览","Finish ✓":"完成 ✓","🎨 Peel Back Stencil (55%)":"🎨 掀开定制贴膜 (55%)","Peel Back Stencil (55%)":"掀开定制贴膜 (55%)","2. 3D Sandbox Mapper":"2. 3D 沙盒映射","🎨 2. 3D Sandbox Mapper":"🎨 2. 3D 沙盒映射","3. Real-World Mapper":"3. 真实设备联动","⚡ 3. Real-World Mapper":"⚡ 3. 真实设备联动","4. 3D Smart Home":"4. 3D 智能家居","🏠 4. 3D Smart Home":"🏠 4. 3D 智能家居","5. Connection Settings":"5. 连接与桥接设置","⚙️ 5. Connection Settings":"⚙️ 5. 连接与桥接设置","🔄 SYNC HUB REMOTES":"🔄 同步网关遥控器","SYNC HUB REMOTES":"同步网关遥控器","HUB #/REMOTES ↗":"网关遥控页 ↗","🎨 STENCIL STUDIO":"🎨 面板贴膜工坊","STENCIL STUDIO":"面板贴膜工坊","↔ STANDARD WIDTH":"↔ 标准宽度","STANDARD WIDTH":"标准宽度","↔ FULL WIDTH":"↔ 全宽视图","FULL WIDTH":"全宽视图","Pop Out Fullscreen 3D (:8588) ↗":"全屏弹出 3D 视图 (:8588) ↗","Green = Physical Remote RF":"绿灯 = 实体遥控射频 (RF)","Amber = Plugin UI Click":"橙灯 = 插件界面点击","Listening to Dual-Radio Hub...":"正在监听双射频网关...","Connected to MQTT & Hub":"已连接 MQTT 与射频网关","Real-World Button → Action Plumbing":"实体/虚拟按键 → 真实设备动作联动","Route physical remote buttons/sliders to real Homebridge accessories, MQTT, Webhooks, or Home Assistant.":"将实体遥控器按键与滑条路由至真实 Homebridge 配件、MQTT、Webhook 或 Home Assistant。","🎯 LEARN PHYSICAL REMOTE BUTTON":"🎯 学习实体遥控器按键","LEARN PHYSICAL REMOTE BUTTON":"学习实体遥控器按键","Listening... Press any physical remote button!":"正在监听... 请按下任意实体遥控器按键！","1. When Remote":"1. 触发遥控器","Any Configured Remote (*)":"任意已配置遥控器 (*)","2. On Zone":"2. 所属分区","All Zones (*)":"所有分区 (*)","Zone 0 (Master)":"分区 0 (总控)","Zone 1":"分区 1","Zone 2":"分区 2","Zone 3":"分区 3","Zone 4":"分区 4","Zone 5":"分区 5","Zone 6":"分区 6","Zone 7":"分区 7","Zone 8":"分区 8","3. Sends Button / Slider":"3. 触发按键 / 滑条 / 手势","ON (Short Press)":"开启 ON (短按)","OFF (Short Press)":"关闭 OFF (短按)","Toggle / Any ON-OFF":"切换开关 / 任意开关","Double Tap (2x)":"双击 (2x)","Triple Tap (3x)":"三连击 (3x)","Long Hold":"长按 (Hold)","Brightness Slider":"亮度滑条","Color Wheel (Hue)":"色环 (Hue)","Color Temp (CCT)":"色温滑条 (CCT)","4. Target Integration Type":"4. 目标集成类型","🏠 Real Homebridge Device":"🏠 真实 Homebridge 设备","Real Homebridge Device":"真实 Homebridge 设备","MQTT Publish":"MQTT 消息发布","HTTP Webhook":"HTTP Webhook 调用","Home Assistant Service":"Home Assistant 服务调用","Rule Label":"规则备注名称","e.g. B8 Zone 2 -> Open Patio Blind":"例如：B8 分区 2 -> 打开露台卷帘","Behavior":"执行动作行为","Auto-Follow Remote":"自动跟随遥控器状态","Toggle On/Off":"切换开/关","Turn On / Open":"开启 / 打开","Turn Off / Close":"关闭 / 降下","+ SAVE REAL-WORLD RULE":"+ 保存真实联动规则","SAVE REAL-WORLD RULE":"保存真实联动规则","▶ TEST":"▶ 测试","TEST":"测试","DELETE":"删除","Delete":"删除","Configured Remotes & Wall Panels":"已配置的遥控器与面板","3D Virtual Smart Home Twin":"3D 虚拟智能家居数字孪生","Expose 3D Sandbox Accessories to HomeKit":"将 3D 沙盒虚拟配件暴露至 HomeKit","Keep disabled on production bridges or isolate inside a dedicated Child Bridge so virtual 3D devices do not clutter Apple Home or Alexa.":"在正式环境中建议关闭或使用独立子桥接 (Child Bridge) 隔离，避免 3D 虚拟设备混入 Apple 家庭或 Alexa。","MiLight Hub HTTP URL":"MiLight 网关 HTTP 地址","MQTT Broker URL":"MQTT 服务器地址","MQTT Username":"MQTT 用户名","MQTT Password":"MQTT 密码","Test Connection":"测试连接"},"patterns":[["^Zone\\s+(\\d+)$","分区 $1"],["^(?:\\uD83C\\uDFA8\\s*)?Peel Back Stencil\\s*\\((\\d+%?)\\)$","🎨 掀开定制贴膜 ($1)"],["^Active 3D Sandbox Mappings\\s*\\((\\d+)\\)$","已启用的 3D 沙盒映射 ($1)"],["^Active Real-World Rules\\s*\\((\\d+)\\)$","已启用的真实联动规则 ($1)"],["^(?:\\uD83D\\uDD79\\uFE0F?\\s*|\\uD83C\\uDFA8\\s*)?1\\.\\s*Remotes\\s*\\((\\d+)\\)$","1. 遥控与面板 ($1)"],["^GUIDED TIP (\\d+) OF (\\d+)$","功能导览 第 $1 / $2 步"]]}
  };

  const norm = (s) => String(s || "").replace(/\uFE0F/g, "").replace(/\s+/g, " ").trim();
  
  /* [MLRS_EXTRA_ZH_KEYS_V1] */
  const EXTRA_ZH = {"Stencils": "贴膜工坊", "🎨 Stencils": "🎨 贴膜工坊", "3D Home": "3D 空间", "🏠 3D Home": "🏠 3D 空间", "Overview": "网关总览", "🏡 Overview": "🏡 全屋总览", "← Back to Plugin Settings": "← 返回插件设置", "🧭 Guided Remote Builder": "🧭 遥控配置向导", "🧩 Sample Catalog": "🧩 贴膜与样板库", "💡 Interactive Tour (12)": "💡 交互式导览 (12)", "🔇 Voice Guide: OFF": "🔇 语音导览：关", "🔊 Voice Guide: ON": "🔊 语音导览：开", "🏷️ Labels: All": "🏷️ 标签：全部", "🌙 Dark": "🌙 深色", "☀️ Light": "☀️ 浅色", "🎛️ Smart Tiles": "🎛️ 智能磁贴", "⊞ Split View": "⊞ 同屏分栏", "🏠 3D Space": "🏠 3D 空间", "⚙️ Broker, ESP32 Hub URL & HomeKit Exposure Settings": "⚙️ MQTT 服务器、ESP32 网关地址与 HomeKit 桥接设置", "⚙️ Broker, ESP32 Hub URL & HomeKit Exposure Settings (Saved in config.json)": "⚙️ MQTT 服务器、ESP32 网关地址与 HomeKit 桥接设置 (保存于 config.json)", "Broker, ESP32 Hub URL & HomeKit Exposure Settings": "MQTT 服务器、ESP32 网关地址与 HomeKit 桥接设置"};
  Object.assign(DICTS['zh-CN'].exact, EXTRA_ZH);
  const NORM_ZH = {};
  const REV_ZH = {};
  Object.entries(DICTS["zh-CN"].exact || {}).forEach(([enStr, zhStr]) => {
    NORM_ZH[norm(enStr)] = zhStr;
    REV_ZH[zhStr] = enStr;
    REV_ZH[norm(zhStr)] = enStr;
  });

  const PATS_ZH = (DICTS["zh-CN"].patterns || []).map(([rx, rep]) => [new RegExp(rx), rep]);
  PATS_ZH.push([/^⚙️\s*Broker,\s*ESP32 Hub URL.*$/i, "⚙️ MQTT、ESP32 网关与 HomeKit 桥接设置"]);
  PATS_ZH.push([/^📡\s*Remote Reach:(.*)$/i, "📡 跨生态遥控覆盖：$1"]);
  PATS_ZH.push([/Petal Hybrid:\s*Zone-1 Whole 3D Home\s*\(6-Petal Ring \+ Split Bars\)/i, "花瓣混控：1区全屋 3D 智能空间 (六瓣环 + 分段条)"]);
  const REV_PATS = [
    [/^功能导览 第 (\d+) \/ (\d+) 步$/, (m) => "GUIDED TIP " + m[1] + " OF " + m[2]],
    [/^1\. 遥控与面板 \((\d+)\)$/, (m) => "1. Remotes (" + m[1] + ")"],
    [/^已启用的真实联动规则 \((\d+)\)$/, (m) => "Active Real-World Rules (" + m[1] + ")"],
    [/^已启用的 3D 沙盒映射 \((\d+)\)$/, (m) => "Active 3D Sandbox Mappings (" + m[1] + ")"],
    [/^🎨 掀开定制贴膜 \((\d+%?)\)$/, (m) => "🎨 Peel Back Stencil (" + m[1] + ")"],
    [/^分区 (\d+)$/, (m) => "Zone " + m[1]]
  ];

  function restoreEn(raw) {
    if (!raw) return raw;
    const lead = (raw.match(/^\s*/) || [""])[0];
    const trail = (raw.match(/\s*$/) || [""])[0];
    const core = raw.slice(lead.length, raw.length - trail.length);
    if (!core) return raw;
    if (Object.prototype.hasOwnProperty.call(REV_ZH, core)) return lead + REV_ZH[core] + trail;
    const nk = norm(core);
    if (Object.prototype.hasOwnProperty.call(REV_ZH, nk)) return lead + REV_ZH[nk] + trail;
    for (const [rx, fn] of REV_PATS) {
      const m = core.match(rx);
      if (m) return lead + fn(m) + trail;
    }
    return raw;
  }

  function tr(raw, lang) {
    if (!raw) return raw;
    if (lang === "en") return restoreEn(raw);
    const lead = (raw.match(/^\s*/) || [""])[0];
    const trail = (raw.match(/\s*$/) || [""])[0];
    const core = raw.slice(lead.length, raw.length - trail.length);
    if (!core) return raw;
    const ex = DICTS["zh-CN"].exact;
    if (Object.prototype.hasOwnProperty.call(ex, core)) return lead + ex[core] + trail;
    const nk = norm(core);
    if (Object.prototype.hasOwnProperty.call(NORM_ZH, nk)) return lead + NORM_ZH[nk] + trail;
    for (const [rx, rep] of PATS_ZH) {
      if (rx.test(core)) return lead + core.replace(rx, rep) + trail;
    }
    return raw;
  }

  const origText = new WeakMap();
  const origAttr = new WeakMap();
  let busy = false;

  function applyDom(root, lang) {
    if (!root || busy) return;
    busy = true;
    try {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const p = node.parentElement;
        if (!p) continue;
        const tag = p.tagName;
        if (tag === "SCRIPT" || tag === "STYLE" || tag === "CODE" || tag === "PRE" || tag === "TEXTAREA") continue;
        if (p.closest("[data-no-i18n='1']") || p.closest("svg")) continue;
        const cur = node.nodeValue || "";
        if (!cur.trim()) continue;
        if (lang === "en") {
          const r = restoreEn(cur);
          origText.set(node, r);
          if (node.nodeValue !== r) node.nodeValue = r;
        } else {
          if (!origText.has(node)) {
            origText.set(node, cur);
          } else {
            const prev = origText.get(node);
            if (cur !== tr(prev, lang) && cur !== prev && restoreEn(cur) === cur) {
              origText.set(node, cur);
            }
          }
          const next = tr(origText.get(node), lang);
          if (node.nodeValue !== next) node.nodeValue = next;
        }
      }

      if (root.querySelectorAll) {
        root.querySelectorAll("[placeholder],[title],[aria-label]").forEach((el) => {
          if (el.closest("[data-no-i18n='1']")) return;
          let rec = origAttr.get(el);
          if (!rec) { rec = {}; origAttr.set(el, rec); }
          ["placeholder", "title", "aria-label"].forEach((a) => {
            if (!el.hasAttribute(a)) return;
            const cur = el.getAttribute(a) || "";
            if (lang === "en") {
              const r = restoreEn(cur);
              rec[a] = r;
              if (cur !== r) el.setAttribute(a, r);
            } else {
              if (rec[a] === undefined) rec[a] = cur;
              const next = tr(rec[a], lang);
              if (cur !== next) el.setAttribute(a, next);
            }
          });
        });
      }
    } finally {
      busy = false;
    }
  }

  let curLang = "en";
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "zh-CN" || saved === "en") curLang = saved;
  } catch {}

  let _langNodes = null;
  function syncResponsiveLangDom() {
    if (!_langNodes) return;
    const { pill, bEn, bZh, bMob } = _langNodes;
    const isMob = typeof window !== "undefined" && (window.innerWidth <= 480 || (window.matchMedia && window.matchMedia("(max-width: 480px)").matches));
    if (isMob) {
      if (bEn.parentElement) bEn.remove();
      if (bZh.parentElement) bZh.remove();
      if (bMob.parentElement !== pill) pill.appendChild(bMob);
      bMob.style.setProperty("display", "inline-flex", "important");
      bMob.style.setProperty("height", "30px", "important");
      bMob.style.setProperty("min-height", "30px", "important");
      bMob.style.setProperty("min-width", "40px", "important");
      bMob.style.setProperty("padding", "0 9px", "important");
    } else {
      if (bMob.parentElement) bMob.remove();
      if (bEn.parentElement !== pill) pill.appendChild(bEn);
      if (bZh.parentElement !== pill) pill.appendChild(bZh);
      bEn.style.setProperty("display", "inline-flex", "important");
      bZh.style.setProperty("display", "inline-flex", "important");
      bEn.style.setProperty("height", "30px", "important");
      bZh.style.setProperty("height", "30px", "important");
      bEn.style.setProperty("min-height", "30px", "important");
      bZh.style.setProperty("min-height", "30px", "important");
      bEn.style.setProperty("padding", "0 10px", "important");
      bZh.style.setProperty("padding", "0 10px", "important");
    }
    updatePillStyle();
  }

  function updatePillStyle() {
    const btnEn = (_langNodes && _langNodes.bEn) || document.getElementById("mlrs-hb-lang-en");
    const btnZh = (_langNodes && _langNodes.bZh) || document.getElementById("mlrs-hb-lang-zh");
    const btnMob = (_langNodes && _langNodes.bMob) || document.getElementById("mlrs-hb-lang-mob");
    if (btnEn && btnZh) {
      btnEn.classList.toggle("is-active", curLang === "en");
      btnZh.classList.toggle("is-active", curLang === "zh-CN");
      btnEn.setAttribute("aria-pressed", curLang === "en" ? "true" : "false");
      btnZh.setAttribute("aria-pressed", curLang === "zh-CN" ? "true" : "false");
    }
    if (btnMob) {
      btnMob.textContent = curLang === "en" ? "中文" : "EN";
      btnMob.setAttribute("aria-label", curLang === "en" ? "切换为简体中文" : "Switch to English");
      btnMob.setAttribute("title", curLang === "en" ? "切换为简体中文" : "Switch to English");
    }
  }

  function setLanguage(next) {
    curLang = next === "zh-CN" ? "zh-CN" : "en";
    try { localStorage.setItem(STORAGE_KEY, curLang); } catch {}
    document.documentElement.lang = curLang;
    updatePillStyle();
    if (document.body) applyDom(document.body, curLang);
    try {
      if (typeof window.renderHbOverviewCards === "function") window.renderHbOverviewCards();
    } catch (_) {}
  }

  function mountSwitcher() {
    if (document.getElementById("mlrs-hb-lang-pill") || !document.body) return;
    // Skip if page already rendered its own switcher
    if (document.body.textContent && document.body.textContent.includes("简体中文") && document.querySelector("[data-no-i18n='1']")) return;

    const pill = document.createElement("div");
    pill.id = "mlrs-hb-lang-pill";
    pill.className = "mlrs-lang-pill";
    pill.setAttribute("data-no-i18n", "1");

    const bEn = document.createElement("button");
    bEn.id = "mlrs-hb-lang-en";
    bEn.className = "mlrs-lang-btn";
    bEn.setAttribute("data-mlrs-lang-seg", "1");
    bEn.type = "button";
    bEn.textContent = "EN";
    bEn.onclick = () => setLanguage("en");

    const bZh = document.createElement("button");
    bZh.id = "mlrs-hb-lang-zh";
    bZh.className = "mlrs-lang-btn";
    bZh.setAttribute("data-mlrs-lang-seg", "1");
    bZh.type = "button";
    bZh.textContent = "简体中文";
    bZh.onclick = () => setLanguage("zh-CN");

    const bMob = document.createElement("button");
    bMob.id = "mlrs-hb-lang-mob";
    bMob.className = "mlrs-lang-mob-flip";
    bMob.setAttribute("data-mob-lang-flip", "1");
    bMob.type = "button";
    bMob.textContent = curLang === "en" ? "中文" : "EN";
    bMob.onclick = () => setLanguage(curLang === "en" ? "zh-CN" : "en");

    _langNodes = { pill, bEn, bZh, bMob };

    // Attach cleanly into toolbar if available, otherwise top-right corner
    const toolbar = document.querySelector("#miboxerLinkedBar .mbx-ut-right, .toolbar, .header-actions, .top-bar, header") || null;
    if (toolbar) {
      toolbar.appendChild(pill);
    } else {
      pill.style.position = "fixed";
      pill.style.top = "10px";
      pill.style.right = "14px";
      document.body.appendChild(pill);
    }
    syncResponsiveLangDom();
    if (window.matchMedia) {
      const mq = window.matchMedia("(max-width: 480px)");
      if (mq.addEventListener) mq.addEventListener("change", syncResponsiveLangDom);
      else if (mq.addListener) mq.addListener(syncResponsiveLangDom);
    }
    window.addEventListener("resize", syncResponsiveLangDom, { passive: true });
  }

  function init() {
    mountSwitcher();
    if (document.body) {
      applyDom(document.body, curLang);
      let queued = false;
      const obs = new MutationObserver(() => {
        if (busy || queued) return;
        queued = true;
        Promise.resolve().then(() => {
          queued = false;
          if (document.body) applyDom(document.body, curLang);
        });
      });
      obs.observe(document.body, { childList: true, subtree: true, characterData: true });
    }
  }

  window.MLRS_I18N = { setLanguage, getLanguage: () => curLang, tr };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();


  /* [MLRS_HB_LANG_INFLOW_DOCK_V5] */
  function dockHbLangPillInFlow() {
    const pill = document.getElementById("mlrs-hb-lang-pill");
    const rightRail = document.querySelector("#miboxerLinkedBar .mbx-ut-right") || document.querySelector(".mbx-ut-right");
    if (pill && rightRail) {
      pill.style.position = "static";
      pill.style.top = "auto";
      pill.style.right = "auto";
      pill.style.zIndex = "auto";
      pill.style.margin = "0";
      pill.style.flexShrink = "0";
      const widthBtn = document.getElementById("btnToggleWidth");
      if (pill.parentElement !== rightRail) {
        if (widthBtn && widthBtn.parentElement === rightRail) rightRail.insertBefore(pill, widthBtn);
        else rightRail.appendChild(pill);
      }
      return true;
    }
    return false;
  }
  setInterval(dockHbLangPillInFlow, 250);
  window.addEventListener("DOMContentLoaded", () => setTimeout(dockHbLangPillInFlow, 30));
