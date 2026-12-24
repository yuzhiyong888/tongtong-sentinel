/** ECharts 5 新野兽派（Neo-Brutalism）工程级可视化组件（离线运行，与主界面高对比墨线体系 100% 协调） */

const _instances = new Map();
const _leafletMaps = new Map();
let _mapBaseMode = "vector"; // vector | satellite
let _showNormalPins = false;
let _activeMapState = null; // { map, markersByRid, shell }

function getChart(el) {
  if (!el || typeof window.echarts === "undefined") return null;
  if (_instances.has(el)) {
    _instances.get(el).dispose();
    _instances.delete(el);
  }
  const inst = window.echarts.init(el);
  _instances.set(el, inst);
  return inst;
}

window.addEventListener("resize", () => {
  _instances.forEach((inst) => {
    try { inst.resize(); } catch {}
  });
  _leafletMaps.forEach((map) => {
    try { map.invalidateSize(); } catch {}
  });
});

export function disposeAllCharts() {
  _instances.forEach((inst) => {
    try { inst.dispose(); } catch {}
  });
  _instances.clear();
  _leafletMaps.forEach((map) => {
    try { map.remove(); } catch {}
  });
  _leafletMaps.clear();
  _activeMapState = null;
}

/** 左表联动右图：选中/悬停片区时平滑定位并高亮该点 */
export function focusMapRegion(regionId, { pan = true } = {}) {
  if (!_activeMapState || !regionId) return;
  const { map, markersByRid, shell } = _activeMapState;
  shell.querySelectorAll(".neo-pin.is-selected").forEach((el) => el.classList.remove("is-selected"));
  const rec = markersByRid.get(regionId);
  if (!rec) return;
  const pinEl = rec.marker.getElement()?.querySelector(".neo-pin");
  if (pinEl) pinEl.classList.add("is-selected");
  if (pan) {
    try {
      const targetZoom = Math.max(map.getZoom(), 11);
      map.setView(rec.latLng, targetZoom, { animate: true, duration: 0.35 });
    } catch {}
  }
}

const PALETTE = ["#e60012", "#2563eb", "#d97706", "#059669", "#7c3aed"];
const NEO_TOOLTIP = {
  backgroundColor: "#ffffff",
  borderColor: "#111111",
  borderWidth: 2,
  textStyle: { color: "#111111", fontSize: 12 },
  extraCssText: "box-shadow: 4px 4px 0 #111111; border-radius: 0;",
};

/** 真实交互地理地图（Leaflet + 高德矢量/卫星双底图 · 影响半径热力圈 + 表图双向联动） */
export function renderSpatialMapChart(el, mapData, { selectedCounty = "全部", selectedRegionId = null, onNodeClick = null } = {}) {
  if (!el || !mapData || typeof window.L === "undefined") return;
  const L = window.L;
  const common = window.UnicomMapCommon;

  if (_leafletMaps.has(el)) {
    try { _leafletMaps.get(el).remove(); } catch {}
    _leafletMaps.delete(el);
  }

  const allNodes = mapData.nodes || [];
  const allGeoLinks = mapData.geo_links || [];
  const nodes = selectedCounty === "全部" ? allNodes : allNodes.filter((n) => n.county === selectedCounty);

  el.innerHTML = `
    <div class="neo-map-shell ${_mapBaseMode === "vector" ? "mode-vector" : "mode-sat"} ${_showNormalPins ? "" : "hide-normal"}">
      <div class="neo-map-toolbar">
        <span class="neo-map-offline-pill" data-offline-pill hidden>内网/离线模式 · 本地坐标底图</span>
        <div class="neo-map-seg">
          <button type="button" data-mode="vector" class="${_mapBaseMode === "vector" ? "active" : ""}">矢量街道</button>
          <button type="button" data-mode="satellite" class="${_mapBaseMode === "satellite" ? "active" : ""}">卫星影像</button>
        </div>
        <button type="button" class="neo-map-btn ${_showNormalPins ? "active" : ""}" data-act="normal" title="显示或隐藏常规无异常片区点位">${_showNormalPins ? "隐藏常规" : "显常规点"}</button>
        <button type="button" class="neo-map-btn" data-act="fit">全览</button>
      </div>
      <div class="neo-map-canvas" style="width:100%;height:100%;"></div>
    </div>
  `;

  const shell = el.querySelector(".neo-map-shell");
  const canvas = el.querySelector(".neo-map-canvas");
  const offlinePill = el.querySelector("[data-offline-pill]");

  const map = L.map(canvas, {
    center: [34.66, 113.86],
    zoom: 10,
    zoomControl: true,
    scrollWheelZoom: true,
    fadeAnimation: false,
  });
  _leafletMaps.set(el, map);

  const { vectorLayer, satelliteGroup, isOffline } = common.createAmapLayers(L, {
    compactAttr: false,
    onOfflineFallback: () => {
      if (offlinePill) offlinePill.hidden = false;
    },
  });
  if (_mapBaseMode === "satellite") satelliteGroup.addTo(map);
  else vectorLayer.addTo(map);

  // 1) ODN 乡镇汇聚拓扑虚线（仅在显示常规点或放大视图下作为轻量参考）
  const visibleGeoSet = new Set(nodes.map((n) => `${n.lat},${n.lng}`));
  const linkLayer = L.layerGroup();
  allGeoLinks.forEach((seg) => {
    if (selectedCounty !== "全部" && !visibleGeoSet.has(`${seg[1][0]},${seg[1][1]}`)) return;
    L.polyline(seg, {
      color: "#111111",
      weight: 1.1,
      opacity: 0.28,
      dashArray: "4 4",
      interactive: false,
    }).addTo(linkLayer);
  });
  if (_showNormalPins) linkLayer.addTo(map);

  // 2) 分级片区落点 + 重点/关注半透地理影响半径圆（替代生硬虚线大方框）
  const order = { 常规: 1, 无异常: 1, 苗头: 2, 关注: 3, 重点预警: 4 };
  const sortedNodes = [...nodes].sort((a, b) => (order[a.level] || 0) - (order[b.level] || 0));
  const latLngs = [];
  const alertLatLngs = [];
  const markersByRid = new Map();
  let activeTipMarker = null;
  const clearActiveTip = () => {
    if (activeTipMarker) {
      try { activeTipMarker.closeTooltip(); } catch {}
      activeTipMarker = null;
    }
  };
  map.on("movestart zoomstart dragstart", clearActiveTip);

  sortedNodes.forEach((n) => {
    if (n.lat == null || n.lng == null) return;
    const ll = [n.lat, n.lng];
    latLngs.push(ll);
    const isFocus = n.level === "重点预警";
    const isWatch = n.level === "关注";
    const isEarly = n.level === "苗头";
    const isNormal = !isFocus && !isWatch && !isEarly;
    if (isFocus || isWatch) alertLatLngs.push(ll);

    if (isFocus) {
      L.circle(ll, {
        radius: 2600,
        color: "#e60012",
        weight: 1.5,
        dashArray: "4 3",
        fillColor: "#e60012",
        fillOpacity: 0.14,
        interactive: false,
      }).addTo(map);
    } else if (isWatch) {
      L.circle(ll, {
        radius: 1700,
        color: "#b45309",
        weight: 1.2,
        fillColor: "#ffe14d",
        fillOpacity: 0.18,
        interactive: false,
      }).addTo(map);
    }

    const isSel = selectedRegionId && n.region_id === selectedRegionId;
    const lvCls = isFocus ? "lv-focus" : isWatch ? "lv-watch" : isEarly ? "lv-early" : "lv-normal";
    const shortNm = common.shortRegionName(n.region_name);
    const lblHtml = isFocus
      ? `<span class="neo-pin-lbl">${shortNm}·${n.count}起</span>`
      : isWatch
        ? `<span class="neo-pin-lbl">${shortNm} ${n.count}</span>`
        : "";
    const icon = L.divIcon({
      className: `neo-pin-icon ${isNormal ? "neo-pin-normal-mk" : ""}`,
      html: `<div class="neo-pin ${lvCls} ${isSel ? "is-selected" : ""}">${lblHtml}<span class="neo-pin-dot">${isWatch ? n.count : ""}</span></div>`,
      iconSize: [24, 24],
      iconAnchor: [12, 12],
    });

    const lvBg = isFocus ? "#e60012;color:#fff" : isWatch ? "#ffe14d;color:#111" : isEarly ? "#dbeafe;color:#111" : "#f5f2eb;color:#111";
    const urgChips = [];
    if (Number(n.today_new || 0) > 0) {
      urgChips.push(`<span style="background:#ffe4e6;color:#b91c1c;border:1px solid #111;padding:0 4px;font-weight:800;font-size:10.5px;">今日+${n.today_new}</span>`);
    }
    if (Number(n.active_days || 0) >= 2) {
      urgChips.push(`<span style="background:#fef3c7;color:#92400e;border:1px solid #111;padding:0 4px;font-weight:800;font-size:10.5px;">持续${n.active_days}天</span>`);
    }
    if (n.trend_tag) {
      urgChips.push(`<span style="background:#ede9fe;color:#5b21b6;border:1px solid #111;padding:0 4px;font-weight:800;font-size:10.5px;">↗ ${n.trend_tag}</span>`);
    }
    const tipHtml = `
      <div style="font-size:12px;line-height:1.6;min-width:205px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;border-bottom:2px solid #111111;padding-bottom:4px;margin-bottom:5px;">
          <b style="font-size:13.5px;color:#111111;">${n.region_name}</b>
          <span style="background:${lvBg};border:1.5px solid #111;padding:0 6px;font-weight:800;font-size:11px;">${n.level}</span>
        </div>
        <div><b>归属：</b>${n.county} · ${n.town}（${n.scene_label}）</div>
        <div><b>障碍：</b><b>${n.fault_group || "无区域异常"}</b>（${n.count} 起）${urgChips.length ? ` ${urgChips.join(" ")}` : ""}</div>
        ${n.splitter && n.splitter !== "—" ? `<div><b>分光器线索：</b>${n.splitter}</div>` : ""}
        ${n.cause ? `<div><b>疑似外因：</b>${n.cause}</div>` : ""}
        <div><b>涉及处理人：</b>${n.handlers || "—"}</div>
        <div style="margin-top:4px;color:#2563eb;font-weight:800;font-size:11px;">点击直查工单证据与通通研判 →</div>
      </div>
    `;

    const mk = L.marker(ll, {
      icon,
      zIndexOffset: isFocus ? 600 : isWatch ? 400 : isEarly ? 200 : 50,
    }).addTo(map);
    mk.bindTooltip(tipHtml, {
      direction: "top",
      offset: [0, -14],
      className: "neo-leaflet-tip",
      opacity: 1,
      sticky: false,
      interactive: false,
    });
    mk.on("mouseover", () => {
      if (activeTipMarker && activeTipMarker !== mk) {
        try { activeTipMarker.closeTooltip(); } catch {}
      }
      activeTipMarker = mk;
    });
    mk.on("mouseout", () => {
      try { mk.closeTooltip(); } catch {}
      if (activeTipMarker === mk) activeTipMarker = null;
    });
    mk.on("click", () => {
      clearActiveTip();
      if (onNodeClick) onNodeClick(n);
    });
    markersByRid.set(n.region_id, { marker: mk, latLng: ll, node: n });
  });

  _activeMapState = { map, markersByRid, shell };

  const syncZoomClass = () => {
    shell.classList.toggle("zoom-overview", map.getZoom() <= 10);
  };
  map.on("zoomend", syncZoomClass);

  const fitView = () => {
    const targetPts = alertLatLngs.length && !_showNormalPins ? alertLatLngs : latLngs;
    if (targetPts.length === 1) {
      map.setView(targetPts[0], 13, { animate: false });
    } else if (targetPts.length > 1) {
      map.fitBounds(L.latLngBounds(targetPts), {
        paddingTopLeft: [46, 46],
        paddingBottomRight: [24, 24],
        maxZoom: 13,
        animate: false,
      });
    }
    syncZoomClass();
  };
  fitView();
  setTimeout(() => { try { map.invalidateSize(); syncZoomClass(); } catch {} }, 60);

  // 工具栏：矢量街道 / 卫星影像切换 + 常规点显隐 + 全览复位
  shell.querySelectorAll(".neo-map-seg button").forEach((btn) => {
    btn.onclick = (ev) => {
      ev.stopPropagation();
      const mode = btn.dataset.mode;
      if (mode === _mapBaseMode) return;
      _mapBaseMode = mode;
      shell.querySelectorAll(".neo-map-seg button").forEach((b) => b.classList.toggle("active", b === btn));
      shell.classList.toggle("mode-vector", mode === "vector");
      shell.classList.toggle("mode-sat", mode === "satellite");
      if (isOffline()) return;
      if (mode === "satellite") {
        map.removeLayer(vectorLayer);
        satelliteGroup.addTo(map);
      } else {
        map.removeLayer(satelliteGroup);
        vectorLayer.addTo(map);
      }
    };
  });
  const normBtn = shell.querySelector('[data-act="normal"]');
  if (normBtn) {
    normBtn.onclick = (ev) => {
      ev.stopPropagation();
      _showNormalPins = !_showNormalPins;
      shell.classList.toggle("hide-normal", !_showNormalPins);
      normBtn.textContent = _showNormalPins ? "隐藏常规" : "显常规点";
      if (_showNormalPins) linkLayer.addTo(map);
      else map.removeLayer(linkLayer);
    };
  }
  const fitBtn = shell.querySelector('[data-act="fit"]');
  if (fitBtn) {
    fitBtn.onclick = (ev) => {
      ev.stopPropagation();
      fitView();
    };
  }
}

/** 近 14 天滚动窗口聚集趋势线（新野兽派粗折线 + 实黑轴） */
export function renderTrendChart(el, trendData) {
  const chart = getChart(el);
  if (!chart || !trendData) return;
  const series = (trendData.series || []).map((s, idx) => ({
    name: `${s.region_name} · ${s.fault_group.replace(/\(.*\)/, "")}`,
    type: "line",
    smooth: false,
    symbol: "rect",
    symbolSize: 7,
    lineStyle: { width: idx === 0 ? 3 : 2.4, color: PALETTE[idx % PALETTE.length] },
    itemStyle: { color: PALETTE[idx % PALETTE.length], borderColor: "#111111", borderWidth: 1.2 },
    data: s.values,
    markLine: idx === 0
      ? {
          silent: true,
          symbol: "none",
          label: { position: "insideEndTop", fontSize: 11, fontWeight: 800 },
          data: [
            {
              yAxis: trendData.focus_threshold,
              name: "重点线",
              lineStyle: { color: "#e60012", type: "dashed", width: 2 },
              label: { formatter: `重点线 ${trendData.focus_threshold}起`, color: "#e60012" },
            },
            {
              yAxis: trendData.watch_threshold,
              name: "关注线",
              lineStyle: { color: "#111111", type: "dotted", width: 1.6 },
              label: { formatter: `关注线 ${trendData.watch_threshold}起`, color: "#111111" },
            },
          ],
        }
      : undefined,
  }));

  chart.setOption({
    animationDuration: 280,
    backgroundColor: "#ffffff",
    tooltip: { ...NEO_TOOLTIP, trigger: "axis" },
    legend: { top: 2, left: 0, textStyle: { fontSize: 11.5, fontWeight: 700, color: "#111111" }, itemWidth: 14, itemHeight: 8 },
    grid: { top: 48, right: 16, bottom: 24, left: 32 },
    xAxis: {
      type: "category",
      data: trendData.dates || [],
      axisLine: { lineStyle: { color: "#111111", width: 1.8 } },
      axisLabel: { color: "#111111", fontSize: 11, fontWeight: 700, fontFamily: "Consolas, monospace" },
    },
    yAxis: {
      type: "value",
      minInterval: 1,
      axisLine: { show: true, lineStyle: { color: "#111111", width: 1.8 } },
      splitLine: { lineStyle: { color: "#e5dfd3", type: "dashed" } },
      axisLabel: { color: "#111111", fontSize: 11, fontWeight: 700, fontFamily: "Consolas, monospace" },
    },
    series: series.length ? series : [{ type: "line", data: [] }],
  });
}

/** 6 个 4 小时时段报障潮汐柱状图（硬黑描边直角柱） */
export function renderHourlyChart(el, hourly) {
  const chart = getChart(el);
  if (!chart) return;
  chart.setOption({
    animationDuration: 280,
    backgroundColor: "#ffffff",
    tooltip: { ...NEO_TOOLTIP, trigger: "axis", axisPointer: { type: "shadow" } },
    legend: { top: 2, right: 8, textStyle: { fontSize: 12, fontWeight: 700, color: "#111111" } },
    grid: { top: 34, right: 14, bottom: 28, left: 36 },
    xAxis: {
      type: "category",
      data: hourly.map((h) => h.slot),
      axisLine: { lineStyle: { color: "#111111", width: 1.8 } },
      axisLabel: { color: "#111111", fontSize: 11.5, fontWeight: 700 },
    },
    yAxis: {
      type: "value",
      minInterval: 1,
      axisLine: { show: true, lineStyle: { color: "#111111", width: 1.8 } },
      splitLine: { lineStyle: { color: "#e5dfd3", type: "dashed" } },
      axisLabel: { color: "#111111", fontSize: 11, fontWeight: 700 },
    },
    series: [
      {
        name: "本期独立事件",
        type: "bar",
        barMaxWidth: 26,
        itemStyle: { color: "#2563eb", borderColor: "#111111", borderWidth: 1.8, borderRadius: 0 },
        data: hourly.map((h) => h.current),
      },
      {
        name: "上期同期",
        type: "bar",
        barMaxWidth: 26,
        itemStyle: { color: "#ffe14d", borderColor: "#111111", borderWidth: 1.8, borderRadius: 0 },
        data: hourly.map((h) => h.prior),
      },
    ],
  });
}

/** 调研页：全链路去噪漏斗水平条形图 */
export function renderFunnelChart(el, funnel) {
  const chart = getChart(el);
  if (!chart) return;
  const colors = ["#e5dfd3", "#dbeafe", "#5ce6a0", "#ffe14d", "#e60012"];
  chart.setOption({
    animationDuration: 300,
    backgroundColor: "#ffffff",
    tooltip: {
      ...NEO_TOOLTIP,
      trigger: "axis",
      axisPointer: { type: "shadow" },
      formatter: (params) => {
        const idx = params[0].dataIndex;
        const item = funnel[idx];
        return `<b>${item.stage}</b><br/>数量：<b>${item.count}</b>${item.removed ? `<br/>本环节过滤：${item.removed}` : ""}<br/><span style="color:#525252">${item.desc}</span>`;
      },
    },
    grid: { top: 12, right: 56, bottom: 16, left: 196 },
    xAxis: {
      type: "value",
      splitNumber: 3,
      axisLine: { show: true, lineStyle: { color: "#111111", width: 1.8 } },
      splitLine: { lineStyle: { color: "#e5dfd3", type: "dashed" } },
      axisLabel: { color: "#111111", fontSize: 11, fontWeight: 700 },
    },
    yAxis: {
      type: "category",
      inverse: true,
      data: funnel.map((f) => f.stage),
      axisLine: { lineStyle: { color: "#111111", width: 1.8 } },
      axisLabel: { color: "#111111", fontSize: 12, fontWeight: 800 },
    },
    series: [
      {
        type: "bar",
        barMaxWidth: 24,
        data: funnel.map((f, i) => ({
          value: f.count,
          itemStyle: { color: colors[i % colors.length], borderColor: "#111111", borderWidth: 1.8, borderRadius: 0 },
        })),
        label: { show: true, position: "right", color: "#111111", fontWeight: 900, fontSize: 12, fontFamily: "Consolas, monospace" },
      },
    ],
  });
}

/** 调研页：历史回放提前量对比条形图 */
export function renderReplayChart(el, items) {
  const chart = getChart(el);
  if (!chart) return;
  const valid = (items || []).filter((x) => x.lead_days !== null && x.lead_days !== undefined);
  chart.setOption({
    animationDuration: 300,
    backgroundColor: "#ffffff",
    tooltip: {
      ...NEO_TOOLTIP,
      trigger: "axis",
      formatter: (params) => {
        const it = valid[params[0].dataIndex];
        return `<b>${it.county}·${it.region}</b><br/>系统预警日：${it.sys_focus_date}<br/>模拟人工发现：${it.manual_found_date}<br/>提前发现：<b>${it.lead_days} 天</b>`;
      },
    },
    grid: { top: 20, right: 86, bottom: 26, left: 86 },
    xAxis: {
      type: "value",
      name: "天",
      nameTextStyle: { color: "#111111", fontSize: 11, fontWeight: 800 },
      axisLine: { show: true, lineStyle: { color: "#111111", width: 1.8 } },
      splitLine: { lineStyle: { color: "#e5dfd3", type: "dashed" } },
      axisLabel: { color: "#111111", fontWeight: 700 },
    },
    yAxis: {
      type: "category",
      data: valid.map((x) => x.region),
      axisLine: { lineStyle: { color: "#111111", width: 1.8 } },
      axisLabel: { color: "#111111", fontSize: 12, fontWeight: 800 },
    },
    series: [
      {
        type: "bar",
        barMaxWidth: 24,
        data: valid.map((x) => x.lead_days),
        itemStyle: { color: "#2563eb", borderColor: "#111111", borderWidth: 1.8, borderRadius: 0 },
        label: { show: true, position: "right", formatter: "提前 {c} 天", color: "#111111", fontWeight: 900, fontSize: 12 },
      },
    ],
  });
}
