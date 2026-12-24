/** 主应用控制器：导航路由、全局参数栏、通通配置与手机端H5扫码弹窗 */
import { apiGet, apiPost, clearApiCache, copyText, esc, prefetchApi, qs, toast } from "./api.js";
import { disposeAllCharts } from "./charts.js";
import { initDrawer } from "./drawer.js";
import { renderAnalyticsPage, renderReportsPage, renderResearchPage } from "./pages_analytics.js";
import { renderDashboardPage, renderIntakePage, renderQualityPage } from "./pages_core.js";
import { AppState, queryParams } from "./state.js";

const PAGE_META = {
  dashboard: ["区域预警工作台", "高德真地图预警定位 · 跨户区域共性排查与处置闭环"],
  intake: ["数据导入与补录", "14列管厅日报Excel拖拽导入 · 装维群/语音一键补录"],
  quality: ["待核工单与字典", "跨县同名村防串区校正 · 跨表疑似重复拆分 · 片区字典"],
  analytics: ["趋势分析与排班", "农村外力施工/无人机 vs 城区老旧小区 · 时段分布与装维排班"],
  research: ["规则验证与回放", "工单筛选聚焦过程 · 7天5起阈值对比 · 历史案例提前发现验证"],
  reports: ["日报生成与导出", "通通管理决策简报 · 正式打印版日报 · Excel 整治清单导出"],
};

function updateAiIndicator(ai) {
  const dot = document.getElementById("aiStatusDot");
  const txt = document.getElementById("aiStatusText");
  if (!ai || !dot || !txt) return;
  if (ai.configured) {
    dot.classList.add("online");
    txt.textContent = "通通在线";
    txt.title = `${ai.provider} · ${ai.model}`;
  } else {
    dot.classList.remove("online");
    txt.textContent = "通通离线兜底";
  }
}

function syncTopControls() {
  document.getElementById("ctrlWorkspace").value = AppState.workspace;
  document.getElementById("ctrlAsOf").value = AppState.as_of;
  document.getElementById("focusVal").textContent = String(AppState.focus_threshold);
  document.getElementById("ctrlOnlyReg").checked = AppState.only_regional_cats;
  const sumEl = document.getElementById("caliberSummary");
  if (sumEl) {
    sumEl.textContent = `≥${AppState.focus_threshold}起${AppState.only_regional_cats ? "" : "·含户内"}`;
  }
  document.querySelectorAll("#ctrlWindowSeg button").forEach((b) => {
    b.classList.toggle("active", Number(b.dataset.days) === AppState.window_days);
  });
}

async function loadBootstrap(workspace) {
  const bs = await apiGet("/api/bootstrap", { workspace });
  AppState.bootstrap = bs;
  const dateIn = document.getElementById("ctrlAsOf");
  dateIn.min = bs.date_range.min;
  dateIn.max = bs.date_range.max;
  if (!AppState.as_of || AppState.as_of < bs.date_range.min || AppState.as_of > bs.date_range.max) {
    AppState.as_of = bs.date_range.default;
  }
  updateAiIndicator(bs.ai);
  syncTopControls();
}

async function renderCurrentPage() {
  disposeAllCharts();
  const root = document.getElementById("pageRoot");
  const [title, sub] = PAGE_META[AppState.page] || PAGE_META.dashboard;
  document.getElementById("pageTitle").textContent = title;
  document.getElementById("pageSub").textContent = sub;
  document.querySelectorAll("#sideNav .nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.page === AppState.page);
  });

  const helpers = {
    navigate: (p) => {
      AppState.page = p;
      renderCurrentPage();
    },
    refresh: () => renderCurrentPage(),
    reloadBootstrap: () => loadBootstrap(AppState.workspace),
    openFollowups: () => openFollowupModal(),
    switchWorkspace: async (ws) => {
      AppState.workspace = ws;
      AppState.as_of = "";
      await loadBootstrap(ws);
      AppState.page = "dashboard";
      renderCurrentPage();
    },
    applyWindowAndFocus: (wd, th) => {
      AppState.window_days = wd;
      AppState.focus_threshold = th;
      AppState.watch_threshold = Math.min(3, th);
      syncTopControls();
      renderCurrentPage();
    },
  };

  try {
    if (AppState.page === "dashboard") await renderDashboardPage(root, helpers);
    else if (AppState.page === "intake") await renderIntakePage(root, helpers);
    else if (AppState.page === "quality") await renderQualityPage(root, helpers);
    else if (AppState.page === "analytics") await renderAnalyticsPage(root);
    else if (AppState.page === "research") await renderResearchPage(root, helpers);
    else if (AppState.page === "reports") await renderReportsPage(root);
  } catch (err) {
    root.innerHTML = `<div class="empty-box">页面加载失败：${err.message}</div>`;
  }
}

function wireEvents() {
  document.querySelectorAll("#sideNav .nav-item").forEach((btn) => {
    btn.onclick = () => {
      AppState.page = btn.dataset.page;
      renderCurrentPage();
    };
  });

  document.getElementById("ctrlWorkspace").onchange = async (e) => {
    AppState.workspace = e.target.value;
    AppState.as_of = "";
    AppState.selectedPair = null;
    await loadBootstrap(AppState.workspace);
    renderCurrentPage();
  };

  document.getElementById("ctrlAsOf").onchange = (e) => {
    AppState.as_of = e.target.value;
    renderCurrentPage();
  };

  document.querySelectorAll("#ctrlWindowSeg button").forEach((btn) => {
    btn.onclick = () => {
      AppState.window_days = Number(btn.dataset.days);
      syncTopControls();
      renderCurrentPage();
    };
  });

  document.getElementById("focusMinus").onclick = () => {
    if (AppState.focus_threshold > 2) {
      AppState.focus_threshold -= 1;
      AppState.watch_threshold = Math.min(3, AppState.focus_threshold);
      syncTopControls();
      renderCurrentPage();
    }
  };
  document.getElementById("focusPlus").onclick = () => {
    if (AppState.focus_threshold < 12) {
      AppState.focus_threshold += 1;
      AppState.watch_threshold = Math.min(3, AppState.focus_threshold);
      syncTopControls();
      renderCurrentPage();
    }
  };

  document.getElementById("ctrlOnlyReg").onchange = (e) => {
    AppState.only_regional_cats = e.target.checked;
    syncTopControls();
    renderCurrentPage();
  };

  // 口径设置 Popover 开关
  const calBtn = document.getElementById("btnCaliberPop");
  const calPop = document.getElementById("caliberPopover");
  if (calBtn && calPop) {
    calBtn.onclick = (ev) => {
      ev.stopPropagation();
      calPop.hidden = !calPop.hidden;
    };
    calPop.onclick = (ev) => ev.stopPropagation();
    document.addEventListener("click", () => { calPop.hidden = true; });
  }

  // 未回单 & 缺原因一键催办弹窗关闭事件
  const fuBg = document.getElementById("followupModalBackdrop");
  if (fuBg) {
    document.getElementById("closeFollowupModalBtn").onclick = () => { fuBg.hidden = true; };
    fuBg.onclick = (e) => { if (e.target === fuBg) fuBg.hidden = true; };
  }

  document.getElementById("btnRefresh").onclick = () => {
    clearApiCache();
    renderCurrentPage();
  };

  // 手机端 H5 领导快报扫码弹窗
  const mobileModalBg = document.getElementById("mobileModalBackdrop");
  let currentMobileUrl = "";

  const loadMobileQr = async (customOrigin = "") => {
    const qrBox = document.getElementById("mobileQrBox");
    qrBox.innerHTML = '<span class="muted">生成二维码中...</span>';
    const params = { ...queryParams() };
    if (customOrigin) params.custom_origin = customOrigin;
    try {
      const res = await apiGet("/api/mobile/qr", params);
      currentMobileUrl = res.url;
      qrBox.innerHTML = res.svg;
      const svgEl = qrBox.querySelector("svg");
      if (svgEl) { svgEl.style.width = "196px"; svgEl.style.height = "196px"; }
      document.getElementById("mobileOriginInput").value = res.origin;
      document.getElementById("btnOpenMobileNewTab").href = res.local_preview_url;
      document.getElementById("mobilePreviewIframe").src = res.local_preview_url;

      const chipsHost = document.getElementById("mobileOriginChips");
      chipsHost.innerHTML = (res.lan_origins || []).slice(0, 4).map((ori) =>
        `<button type="button" class="btn btn-sm btn-ghost qr-ori-chip" style="height:24px;font-size:11px;padding:0 7px;" data-ori="${ori}">${ori.replace("http://", "")}</button>`
      ).join("");
      chipsHost.querySelectorAll(".qr-ori-chip").forEach((c) => {
        c.onclick = () => loadMobileQr(c.dataset.ori);
      });
    } catch (err) {
      qrBox.innerHTML = `<span class="muted">二维码生成失败：${err.message}</span>`;
    }
  };

  document.getElementById("btnOpenMobileQr").onclick = () => {
    mobileModalBg.hidden = false;
    loadMobileQr();
  };
  document.getElementById("closeMobileModalBtn").onclick = () => { mobileModalBg.hidden = true; };
  mobileModalBg.onclick = (e) => { if (e.target === mobileModalBg) mobileModalBg.hidden = true; };
  document.getElementById("btnRegenQr").onclick = () => loadMobileQr(document.getElementById("mobileOriginInput").value.trim());
  document.getElementById("btnCopyMobileUrl").onclick = () => copyText(currentMobileUrl, "手机端 H5 访问链接已复制");

  // 通通 AI 引擎配置弹窗
  const modalBg = document.getElementById("aiModalBackdrop");
  const testResEl = document.getElementById("aiTestResult");

  const openModal = async () => {
    const st = await apiGet("/api/ai/config");
    document.getElementById("cfgBaseUrl").value = st.base_url || "https://api.deepseek.com/v1";
    document.getElementById("cfgModel").value = st.model || "deepseek-chat";
    document.getElementById("cfgApiKey").value = "";
    document.getElementById("cfgKeyHint").textContent = st.configured ? `（当前已配置：${st.api_key_masked}，留空则保持不变）` : "（当前未配置，使用本地离线兜底）";
    testResEl.hidden = true;
    modalBg.hidden = false;
  };
  const closeModal = () => { modalBg.hidden = true; };

  document.getElementById("openAiConfigBtn").onclick = openModal;
  document.getElementById("closeAiModalBtn").onclick = closeModal;
  modalBg.onclick = (e) => { if (e.target === modalBg) closeModal(); };

  document.getElementById("btnSaveAi").onclick = async () => {
    const body = {
      base_url: document.getElementById("cfgBaseUrl").value.trim(),
      model: document.getElementById("cfgModel").value.trim(),
    };
    const keyVal = document.getElementById("cfgApiKey").value.trim();
    if (keyVal) body.api_key = keyVal;
    const st = await apiPost("/api/ai/config", body);
    updateAiIndicator(st);
    toast("通通 AI 引擎配置已保存（仅当前进程有效，安全不入库）", "ok");
    closeModal();
  };

  document.getElementById("btnTestAi").onclick = async () => {
    const keyVal = document.getElementById("cfgApiKey").value.trim();
    if (keyVal) {
      const st = await apiPost("/api/ai/config", {
        api_key: keyVal,
        base_url: document.getElementById("cfgBaseUrl").value.trim(),
        model: document.getElementById("cfgModel").value.trim(),
      });
      updateAiIndicator(st);
    }
    testResEl.hidden = false;
    testResEl.className = "test-result";
    testResEl.textContent = "正在测试通通在线引擎连通性...";
    const r = await apiPost("/api/ai/test");
    testResEl.className = `test-result ${r.ok ? "ok" : "err"}`;
    testResEl.textContent = r.message;
  };
}

async function openFollowupModal(initialFilter = "all") {
  const bg = document.getElementById("followupModalBackdrop");
  const body = document.getElementById("followupModalBody");
  if (!bg || !body) return;
  bg.hidden = false;
  body.innerHTML = '<div class="loading-box">正在按装维师傅汇总未回单与缺原因工单...</div>';
  try {
    const data = await apiGet("/api/followups", queryParams(), { bypassCache: true });
    const sm = data.summary || {};
    const groups = data.groups || [];
    let flt = initialFilter;
    const QUICK_CAUSES = ["户线断", "修下水道挖断户线", "无人机打药刮断户线", "老旧小区光缆老化"];

    const renderList = () => {
      const listHost = document.getElementById("followupListHost");
      if (!listHost) return;
      const visible = groups
        .map((g) => {
          const tks = g.tickets.filter((t) =>
            flt === "unclosed" ? t.is_unclosed : flt === "missing" ? t.is_missing_reason : true
          );
          return { ...g, tickets: tks };
        })
        .filter((g) => g.tickets.length > 0);

      if (!visible.length) {
        listHost.innerHTML = '<div class="empty-box">当前筛选条件下暂无待催办工单。</div>';
        return;
      }
      listHost.innerHTML = visible
        .map(
          (g, idx) => `
          <div class="followup-card">
            <div class="followup-card-hd">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong style="font-size:13.5px;">${esc(g.handler)}</strong>
                <span class="badge badge-focus">待跟进 ${g.tickets.length} 单</span>
                ${g.unclosed_count ? `<span class="badge badge-watch">未回单 ${g.unclosed_count}</span>` : ""}
                ${g.missing_reason_count ? `<span class="badge badge-early">缺原因 ${g.missing_reason_count}</span>` : ""}
                <span class="muted">高频片区：${esc(g.primary_areas)}</span>
              </div>
              <button type="button" class="btn btn-sm btn-primary btn-copy-nudge" data-idx="${idx}">复制微信/企微催办文案</button>
            </div>
            <div class="followup-card-bd">
              ${g.tickets
                .slice(0, 8)
                .map(
                  (t) => `
                  <div class="followup-tk">
                    <div class="followup-tk-top">
                      <div>
                        <span class="mono">${esc(t.occurred_at)}</span> · <b>${esc(t.region_name)}</b>
                        <span class="muted">（${esc(t.user_key)}）</span>
                        ${t.is_unclosed ? '<span class="badge badge-watch">尚未回单</span>' : ""}
                        ${t.is_missing_reason ? '<span class="badge badge-focus">缺原因·待问一线</span>' : ""}
                      </div>
                      <div class="muted">${esc(t.reason_raw !== "—" ? t.reason_raw : t.stage_raw)}</div>
                    </div>
                    ${t.is_missing_reason ? `
                      <div class="followup-fill-row">
                        <div class="followup-fill-chips">
                          <span class="muted" style="font-size:11px;font-weight:800;">快填：</span>
                          ${QUICK_CAUSES.map((c) => `<button type="button" class="fu-chip" data-val="${esc(c)}">${esc(c)}</button>`).join("")}
                        </div>
                        <div class="followup-fill-inputs">
                          <input type="text" class="input fu-rsn-in" style="flex:1;height:28px;font-size:12px;" placeholder="填入师傅核实后的具体原因（如：无人机打药刮断户线）..." />
                          <button type="button" class="btn btn-sm btn-primary btn-save-fu-rsn" data-uid="${esc(t.record_uid)}" style="flex:none;">保存并重算</button>
                        </div>
                      </div>
                    ` : ""}
                  </div>
                `
                )
                .join("")}
            </div>
          </div>
        `
        )
        .join("");

      listHost.querySelectorAll(".btn-copy-nudge").forEach((b) => {
        b.onclick = () => {
          const grp = visible[Number(b.dataset.idx)];
          if (grp) copyText(grp.nudge_text, `已复制给 ${grp.handler} 的群催办/问询文案`);
        };
      });

      listHost.querySelectorAll(".followup-fill-row").forEach((row) => {
        const inp = row.querySelector(".fu-rsn-in");
        const saveBtn = row.querySelector(".btn-save-fu-rsn");
        row.querySelectorAll(".fu-chip").forEach((ch) => {
          ch.onclick = () => {
            if (inp) {
              inp.value = ch.dataset.val;
              inp.focus();
            }
          };
        });
        const submitFill = async () => {
          const rsn = (inp?.value || "").trim();
          if (!rsn) return toast("请先输入或点选核实后的故障原因", "err");
          saveBtn.disabled = true;
          saveBtn.textContent = "重算中...";
          try {
            const res = await apiPost("/api/followups/fill-reason", {
              workspace: AppState.workspace,
              record_uid: saveBtn.dataset.uid,
              reason_raw: rsn,
            });
            toast(`已回填原因，自动归类为「${res.symptom}」，预警与统计已实时刷新`, "ok");
            await openFollowupModal(flt);
            renderCurrentPage();
          } catch (err) {
            toast(`回填失败：${err.message}`, "err");
            saveBtn.disabled = false;
            saveBtn.textContent = "保存并重算";
          }
        };
        if (saveBtn) saveBtn.onclick = submitFill;
        if (inp) inp.onkeydown = (e) => { if (e.key === "Enter") submitFill(); };
      });
    };

    body.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <span class="badge badge-normal">涉及装维 <b>${sm.technician_count ?? 0}</b> 人</span>
          <span class="badge badge-watch">尚未回单 <b>${sm.unclosed_count ?? 0}</b> 件</span>
          <span class="badge badge-focus">缺原因待问 <b>${sm.missing_reason_count ?? 0}</b> 件</span>
        </div>
        <div class="seg-group" id="followupFilterSeg">
          <button type="button" data-f="all" class="${flt === "all" ? "active" : ""}">全部 (${sm.total_tickets ?? 0})</button>
          <button type="button" data-f="unclosed" class="${flt === "unclosed" ? "active" : ""}">尚未回单 (${sm.unclosed_count ?? 0})</button>
          <button type="button" data-f="missing" class="${flt === "missing" ? "active" : ""}">缺原因 (${sm.missing_reason_count ?? 0})</button>
        </div>
      </div>
      <div id="followupListHost"></div>
    `;
    body.querySelectorAll("#followupFilterSeg button").forEach((btn) => {
      btn.onclick = () => {
        flt = btn.dataset.f;
        body.querySelectorAll("#followupFilterSeg button").forEach((x) => x.classList.toggle("active", x === btn));
        renderList();
      };
    });
    renderList();
  } catch (err) {
    body.innerHTML = `<div class="empty-box">加载失败：${esc(err.message)}</div>`;
  }
}

function scheduleIdlePrefetch() {
  const run = () => {
    const p = queryParams();
    prefetchApi("/api/analytics", p);
    prefetchApi("/api/research", p);
    prefetchApi("/api/quality/pending", p);
    prefetchApi("/api/followups", p);
  };
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(run, { timeout: 400 });
  } else {
    setTimeout(run, 120);
  }
}

async function boot() {
  wireEvents();
  initDrawer(() => {
    clearApiCache();
    renderCurrentPage();
  });
  syncTopControls();
  // 并行加载 bootstrap 与首屏工作台，彻底消除串行请求瀑布
  await Promise.all([loadBootstrap(AppState.workspace), renderCurrentPage()]);
  scheduleIdlePrefetch();
}

boot();
