/** 桌面端与手机 H5 共用的真实地理地图底图引擎（高德矢量/卫星 + 内网纯离线 Canvas 坐标网格兜底） */
(function (global) {
  function shortRegionName(name) {
    return String(name || "")
      .replace(/小区$/, "")
      .replace(/第二安置区$/, "二区")
      .replace(/安置区$/, "安置");
  }

  function createOfflineGridLayer(L, { compactAttr = false } = {}) {
    const OfflineGrid = L.GridLayer.extend({
      createTile: function (coords) {
        const tile = document.createElement("canvas");
        const size = this.getTileSize();
        tile.width = size.x;
        tile.height = size.y;
        const ctx = tile.getContext("2d");
        if (!ctx) return tile;

        // 工程米白纸底 + 经纬网格线（零外部网络请求，适配联通内网与离线演练）
        ctx.fillStyle = "#f4efe4";
        ctx.fillRect(0, 0, size.x, size.y);

        ctx.strokeStyle = "rgba(17, 17, 17, 0.14)";
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(0, 0.5);
        ctx.lineTo(size.x, 0.5);
        ctx.moveTo(0.5, 0);
        ctx.lineTo(0.5, size.y);
        ctx.moveTo(0, size.y / 2 + 0.5);
        ctx.lineTo(size.x, size.y / 2 + 0.5);
        ctx.moveTo(size.x / 2 + 0.5, 0);
        ctx.lineTo(size.x / 2 + 0.5, size.y);
        ctx.stroke();

        // 计算瓦片左上角经纬度并标刻轻水印
        const n = Math.pow(2, coords.z);
        const lng = (coords.x / n) * 360 - 180;
        const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * coords.y) / n)));
        const lat = (latRad * 180) / Math.PI;
        ctx.setLineDash([]);
        ctx.fillStyle = "rgba(17, 17, 17, 0.36)";
        ctx.font = "bold 10px Consolas, monospace";
        ctx.fillText(`N${lat.toFixed(2)}° E${lng.toFixed(2)}°`, 6, 14);
        if ((coords.x + coords.y) % 2 === 0) {
          ctx.fillStyle = "rgba(17, 17, 17, 0.08)";
          ctx.font = "bold 11px 'Microsoft YaHei', sans-serif";
          ctx.fillText("内网离线脱敏底图", 18, size.y - 16);
        }
        return tile;
      },
    });
    return new OfflineGrid({
      maxZoom: 18,
      minZoom: 9,
      attribution: compactAttr ? "离线坐标底图" : "内网/离线模式 · 本地脱敏坐标底图",
    });
  }

  function createAmapLayers(L, { compactAttr = false, onOfflineFallback = null } = {}) {
    const vecAttr = compactAttr ? "高德地图(仿真)" : "底图: 高德地图（仿真脱敏落点）";
    const satAttr = compactAttr ? "高德卫星(仿真)" : "影像: 高德卫星（仿真脱敏落点）";

    const vectorLayer = L.tileLayer(
      "https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}",
      { subdomains: ["1", "2", "3", "4"], maxZoom: 18, minZoom: 9, attribution: vecAttr }
    );
    const satImg = L.tileLayer(
      "https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}",
      { subdomains: ["1", "2", "3", "4"], maxZoom: 18, minZoom: 9, attribution: satAttr }
    );
    const satLabels = L.tileLayer(
      "https://webst0{s}.is.autonavi.com/appmaptile?style=8&x={x}&y={y}&z={z}",
      { subdomains: ["1", "2", "3", "4"], maxZoom: 18, minZoom: 9, opacity: 0.92 }
    );
    const satelliteGroup = L.layerGroup([satImg, satLabels]);
    const offlineLayer = createOfflineGridLayer(L, { compactAttr });

    let errCount = 0;
    let offlineActivated = false;
    const activateOffline = (sourceLayer) => {
      if (offlineActivated) return;
      errCount += 1;
      if (errCount < 4) return;
      offlineActivated = true;
      const map = sourceLayer._map;
      if (map) {
        try {
          if (map.hasLayer(vectorLayer)) map.removeLayer(vectorLayer);
          if (map.hasLayer(satelliteGroup)) map.removeLayer(satelliteGroup);
          offlineLayer.addTo(map);
        } catch {}
      }
      if (typeof onOfflineFallback === "function") onOfflineFallback();
    };
    vectorLayer.on("tileerror", () => activateOffline(vectorLayer));
    satImg.on("tileerror", () => activateOffline(satImg));

    return {
      vectorLayer,
      satelliteGroup,
      offlineLayer,
      isOffline: () => offlineActivated,
    };
  }

  global.UnicomMapCommon = {
    shortRegionName,
    createOfflineGridLayer,
    createAmapLayers,
  };
})(window);
