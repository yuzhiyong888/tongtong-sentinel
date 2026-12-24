/** 研判、调研分析与报告页面：
 * 4) 多维趋势与城乡成因研判（城乡双场景专题 + 6时段潮汐 + 环比/三期连升 + 三路自由文本语义实验室）
 * 5) 预警需求调研分析与模型基线（区支撑4大真实痛点 + 全链路去噪漏斗 + 交互式周期×门槛灵敏度矩阵 + 历史回放提前量）
 * 6) 报告中心与整治导出（正式政企日报/周期报告实时预览 + 打印PDF + Excel整治清单）
 */
import { apiGet, apiPost, copyText, esc, qs, toast } from "./api.js";
import { renderFunnelChart, renderHourlyChart, renderReplayChart } from "./charts.js";
import { AppState, queryParams } from "./state.js";

/* ============================================================================
 * 页面 4：多维趋势与城乡成因研判
 * ========================================================================== */
export async function renderAnalyticsPage(root) {
  root.innerHTML = '<div class="loading-box">正在计算多期环比、城乡双场景分布与时段潮汐...</div>';
  const data = await apiGet("/api/analytics", queryParams());
  const rural = data.urban_rural?.rural || {};
  const uold = data.urban_rural?.urban_old || {};
  const wl = data.workload || { summary: {}, rows: [] };
  const dimKeys = Object.keys(data.dims || {});
  let activeDim = "疑似原因";

  const deltaTxt = data.prior === null || data.prior === undefined
    ? "上期历史不足"
    : (data.total - data.prior > 0 ? `较上期 +${data.total - data.prior} 起` : `较上期 ${data.total - data.prior} 起`);

  root.innerHTML = `
    <!-- 城乡双场景专题剖析（直击客户访谈农村施工/无人机 vs 城区老旧小区老化） -->
    <div class="grid-2">
      <div class="scene-box rural">
        <h4>乡镇 / 农村片区专题 · 外力施工与农业作业监测</h4>
        <div class="mini-metrics" style="grid-template-columns:repeat(3,1fr);">
          <div class="mini-m"><span>近 ${data.days} 天农村独立事件</span><b>${rural.total ?? 0} 起</b></div>
          <div class="mini-m"><span>其中「户线断」</span><b style="color:var(--unicom-red)">${rural.drop_wire_count ?? 0} 起</b></div>
          <div class="mini-m"><span>线下直联补录单</span><b>${rural.manual_supplement ?? 0} 起</b></div>
        </div>
        <div class="muted" style="margin-top:8px;">高频外因线索（村改修下水道 / 拆电杆 / 收割机 / 无人机打药）：</div>
        <div class="tag-list">
          ${(rural.top_causes || []).length ? rural.top_causes.map((c) => `<span class="tag-chip"><b>${esc(c.name)}</b> · ${c.count}起</span>`).join("") : '<span class="muted">当前窗口暂无明确外因标签</span>'}
        </div>
      </div>

      <div class="scene-box urban">
        <h4>城区老旧小区专题 · 线路老化与主干劣化监测</h4>
        <div class="mini-metrics" style="grid-template-columns:repeat(3,1fr);">
          <div class="mini-m"><span>近 ${data.days} 天老旧小区事件</span><b>${uold.total ?? 0} 起</b></div>
          <div class="mini-m"><span>主干光路 / 网速慢</span><b style="color:#6d28d9">${uold.trunk_or_slow_count ?? 0} 起</b></div>
          <div class="mini-m"><span>含老化/光衰线索</span><b>${uold.aging_clue_count ?? 0} 起</b></div>
        </div>
        <div class="muted" style="margin-top:8px;">重点关注小区（说明：仅作线路老化提前预警，不替代既有旧机房割接改造流程）：</div>
        <div class="tag-list">
          ${(uold.top_regions || []).length ? uold.top_regions.map((r) => `<span class="tag-chip"><b>${esc(r.name)}</b> · ${r.count}起</span>`).join("") : '<span class="muted">当前窗口暂无聚集小区</span>'}
        </div>
      </div>
    </div>

    <div class="grid-2">
      <!-- 多维环比/三期连升/上月同期 -->
      <section class="card">
        <div class="card-head">
          <h3>多维环比、三期连升与上月同期对比</h3>
          <span class="head-meta">本期 ${data.total} 起（${esc(deltaTxt)}）</span>
        </div>
        <div class="card-body">
          <div class="subtabs" id="dimTabs">
            ${dimKeys.map((k) => `<button type="button" data-dim="${esc(k)}" class="${k === activeDim ? "active" : ""}">${esc(k)}</button>`).join("")}
          </div>
          <div class="table-wrap short" id="dimTableHost"></div>
        </div>
      </section>

      <!-- 6个4小时时段潮汐 -->
      <section class="card">
        <div class="card-head">
          <h3>日内 6 时段（每4小时）报障潮汐分布</h3>
          <span class="head-meta">识别白天施工高发段与晚高峰质差潮汐</span>
        </div>
        <div class="card-body">
          <div id="hourlyChart" class="chart-box tall"></div>
        </div>
      </section>
    </div>

    <!-- 赛题专项：装维人员负荷评估与资源调度辅助决策 -->
    <section class="card">
      <div class="card-head">
        <h3>装维人员负荷评估与资源调度辅助决策</h3>
        <span class="head-meta">在岗 ${wl.summary.total_handlers ?? 0} 人 ｜ 红区承压 <b>${wl.summary.overloaded ?? 0}</b> 人 ｜ 可抽调机动支援 <b style="color:var(--ok)">${wl.summary.available_support ?? 0}</b> 人 ｜ 尚未回单 <b>${wl.summary.unclosed_total ?? 0}</b> 件</span>
      </div>
      ${(wl.summary.dispatch_pairs || []).length ? `
        <div class="dispatch-pair-strip">
          <strong style="white-space:nowrap;">推荐点对点协防方案：</strong>
          ${wl.summary.dispatch_pairs.map((p) => `
            <span class="dispatch-pair-chip">抽调 <b>${esc(p.from_handler)}</b>（${esc(p.from_grid)}·${p.from_tickets}单） → 支援 <b style="color:var(--unicom-red)">${esc(p.to_handler)}</b>（${esc(p.to_areas.split("、")[0])}）</span>
          `).join("")}
        </div>
      ` : ""}
      <div class="card-body flush">
        <div class="table-wrap short">
          <table class="ops-table">
            <thead>
              <tr>
                <th>装维人员</th>
                <th>归属网格</th>
                <th style="text-align:right;">近窗口工单</th>
                <th style="text-align:right;">未回单</th>
                <th style="text-align:right;">超时</th>
                <th style="text-align:right;">均修耗时(h)</th>
                <th>覆盖预警红区</th>
                <th>负荷判定</th>
                <th>资源调度建议</th>
              </tr>
            </thead>
            <tbody>
              ${(wl.rows || []).length ? wl.rows.map((w) => `
                <tr>
                  <td><b>${esc(w.handler)}</b></td>
                  <td class="muted">${esc(w.grids)}</td>
                  <td class="num">${w.window_tickets}</td>
                  <td class="num" style="color:${w.unclosed_count > 0 ? "var(--unicom-red)" : "inherit"}">${w.unclosed_count}</td>
                  <td class="num">${w.timeout_count}</td>
                  <td class="num">${w.avg_repair_hours !== null && w.avg_repair_hours !== undefined ? w.avg_repair_hours : "—"}</td>
                  <td>${w.hotspot_areas !== "无" ? `<span class="badge badge-focus">${esc(w.hotspot_areas)}</span>` : '<span class="muted">无</span>'}</td>
                  <td><span class="badge ${w.load_level.includes("高负荷") ? "badge-focus" : w.load_level.includes("承压") || w.load_level.includes("偏高") ? "badge-watch" : w.load_level.includes("余力") ? "badge-closed" : "badge-normal"}">${esc(w.load_level)}</span></td>
                  <td style="white-space:normal;max-width:260px;">${esc(w.dispatch_suggestion)}</td>
                </tr>
              `).join("") : '<tr><td colspan="9" class="empty-box">暂无装维人员负荷数据</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  `;

  const renderDimTable = () => {
    const rows = data.dims[activeDim] || [];
    const host = document.getElementById("dimTableHost");
    if (!rows.length) {
      host.innerHTML = '<div class="empty-box">暂无该维度对比数据</div>';
      return;
    }
    host.innerHTML = `
      <table class="ops-table">
        <thead><tr><th>${esc(activeDim)}</th><th style="text-align:right;">本期</th><th style="text-align:right;">上期</th><th style="text-align:right;">增量</th><th>环比</th><th style="text-align:right;">上月同期</th><th>走势判断</th></tr></thead>
        <tbody>
          ${rows.slice(0, 30).map((r) => `
            <tr>
              <td><b>${esc(r["名称"])}</b></td>
              <td class="num">${r["本期"]}</td>
              <td class="num">${r["上期"]}</td>
              <td class="num" style="color:${typeof r["增量"] === "number" && r["增量"] > 0 ? "var(--unicom-red)" : "inherit"}">${typeof r["增量"] === "number" && r["增量"] > 0 ? "+" + r["增量"] : r["增量"]}</td>
              <td>${esc(r["环比"])}</td>
              <td class="num">${r["上月同期"]}</td>
              <td><span class="badge ${r["走势"] === "连续三期上升" || r["走势"] === "明显突增" ? "badge-focus" : r["走势"] === "上升" ? "badge-watch" : "badge-normal"}">${esc(r["走势"])}</span></td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    `;
  };

  document.querySelectorAll("#dimTabs button").forEach((btn) => {
    btn.onclick = () => {
      activeDim = btn.dataset.dim;
      document.querySelectorAll("#dimTabs button").forEach((b) => b.classList.toggle("active", b === btn));
      renderDimTable();
    };
  });
  renderDimTable();
  renderHourlyChart(document.getElementById("hourlyChart"), data.hourly || []);
}

/* ============================================================================
 * 页面 5：规则验证与回放（工单筛选聚焦过程 + 7天5起阈值对比 + 历史提前量回放）
 * ========================================================================== */
export async function renderResearchPage(root, { applyWindowAndFocus }) {
  root.innerHTML = '<div class="loading-box">正在加载工单筛选聚焦统计、阈值对比与历史案例回放...</div>';
  const data = await apiGet("/api/research", queryParams());

  root.innerHTML = `
    <!-- 板块1：工单筛选聚焦过程 + 7天5起阈值对比 -->
    <div class="grid-2">
      <section class="card">
        <div class="card-head">
          <h3>一、工单筛选与精准聚焦过程</h3>
          <span class="head-meta">透明展示如何过滤随单营销、移机与个人路由器单，防止误报</span>
        </div>
        <div class="card-body">
          <div id="funnelChart" class="chart-box tall"></div>
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <h3>二、为什么设「7天5起」（不同周期与门槛对比）</h3>
          <span class="head-meta">点击任意格子即可一键切换全局周期与门槛试算</span>
        </div>
        <div class="card-body">
          <p class="muted" style="margin:0 0 10px;">
            周期过短（3天）易漏掉隔日发生的隐蔽外力破坏；周期过长（30天）或门槛过低（3起）会产生过多普通单。实测对照：<b>近 7 天、3 起关注、5 起重点</b>最契合一线排查节奏。
          </p>
          <table class="sens-table">
            <thead>
              <tr>
                <th style="white-space:nowrap;">周期 \ 重点门槛</th>
                <th style="white-space:nowrap;">≥ 3 起</th>
                <th style="white-space:nowrap;">≥ 4 起</th>
                <th style="white-space:nowrap;">≥ 5 起（推荐）</th>
                <th style="white-space:nowrap;">≥ 6 起</th>
              </tr>
            </thead>
            <tbody>
              ${(data.sensitivity_matrix || []).map((row) => `
                <tr>
                  <th>近 ${row.window_days} 天</th>
                  ${row.cells.map((c) => `
                    <td class="sens-cell ${c.is_recommended ? "rec" : ""} ${c.is_current ? "cur" : ""}" data-wd="${c.window_days}" data-th="${c.focus_threshold}" title="点击切换全局参数为 近${c.window_days}天 / 重点≥${c.focus_threshold}起">
                      <strong>${c.focus_count} 组重点</strong>
                      <small>关注 ${c.watch_count} 组${c.is_recommended ? " · 推荐" : ""}</small>
                    </td>
                  `).join("")}
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </section>
    </div>

    <!-- 板块2：历史案例回放评估 -->
    <section class="card">
      <div class="card-head">
        <h3>三、历史案例回放：系统提前预警 vs 人工经验发现</h3>
        <span class="head-meta">
          ${data.avg_lead_days !== null ? `可比案例平均提前 <b>${data.avg_lead_days} 天</b> 发现 ｜ 预计单轮减少重复上门约 <b>${data.estimated_saved_dispatches} 次</b>` : "本地真实库积累多日数据后自动生成回放记录"}
        </span>
      </div>
      <div class="card-body">
        ${(data.replay_items || []).length ? `
          <div class="grid-2" style="align-items:center;margin-bottom:14px;">
            <div id="replayChart" class="chart-box"></div>
            <div class="table-wrap short">
              <table class="ops-table">
                <thead><tr><th>片区</th><th>故障类型 / 外因</th><th>首起日期</th><th>系统达重点</th><th>人工发现</th><th>提前天数</th></tr></thead>
                <tbody>
                  ${data.replay_items.map((it) => `
                    <tr>
                      <td style="white-space:nowrap;"><b>${esc(it.region)}</b><div class="muted">${esc(it.county)}</div></td>
                      <td>${esc(it.symptom)}<div class="muted">${esc(it.cause)}</div></td>
                      <td class="mono">${esc(it.first_event_date)}</td>
                      <td class="mono"><b style="color:var(--blue)">${esc(it.sys_focus_date)}</b></td>
                      <td class="mono">${esc(it.manual_found_date)}</td>
                      <td><span class="badge badge-closed">${it.lead_days !== null ? `提前 ${it.lead_days} 天` : "未触发"}</span></td>
                    </tr>
                  `).join("")}
                </tbody>
              </table>
            </div>
          </div>
        ` : '<div class="empty-box" style="padding:18px;">当前工作区暂无预设模拟对照基线；下方展示历史预警周期台账。</div>'}

        <h4 style="margin:6px 0 8px;font-size:13px;">历史滚动预警记录（持续期间仅更新峰值，不反复刷告警）</h4>
        <div class="table-wrap short">
          <table class="ops-table">
            <thead><tr><th>状态</th><th>区县 · 片区</th><th>故障类别</th><th>首次触发</th><th>达重点日期</th><th>峰值事件</th><th>最高级别</th><th>最近更新</th></tr></thead>
            <tbody>
              ${(data.history_events || []).length ? data.history_events.map((h) => `
                <tr>
                  <td><span class="badge ${h["状态"] === "持续中" ? "badge-focus" : "badge-closed"}">${esc(h["状态"])}</span></td>
                  <td>${esc(h["区县"])} · <b>${esc(h["小区/村"])}</b></td>
                  <td>${esc(h["故障类别"])}</td>
                  <td class="mono">${esc(h["首次触发"])}</td>
                  <td class="mono">${esc(h["正式预警日期"] || "—")}</td>
                  <td class="num">${h["峰值事件数"]} 起</td>
                  <td><span class="badge ${h["最高级别"] === "重点预警" ? "badge-focus" : "badge-watch"}">${esc(h["最高级别"])}</span></td>
                  <td class="mono">${esc(h["最近更新"])}</td>
                </tr>
              `).join("") : '<tr><td colspan="8" class="empty-box">暂无历史预警记录</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  `;

  renderFunnelChart(document.getElementById("funnelChart"), data.funnel || []);
  if ((data.replay_items || []).length) {
    renderReplayChart(document.getElementById("replayChart"), data.replay_items);
  }
  root.querySelectorAll(".sens-cell").forEach((cell) => {
    cell.onclick = () => {
      applyWindowAndFocus(Number(cell.dataset.wd), Number(cell.dataset.th));
      toast(`已切换全局规则：近 ${cell.dataset.wd} 天 / 重点 ≥ ${cell.dataset.th} 起`, "ok");
    };
  });
}

/* ============================================================================
 * 页面 6：报告中心与整治清单导出
 * ========================================================================== */
export async function renderReportsPage(root) {
  let daily = true;
  const buildReportUrl = (isDownload) => `/api/report/html?${qs({ ...queryParams(), daily, download: isDownload })}`;
  const excelUrl = `/api/export/excel?${qs(queryParams())}`;

  root.innerHTML = `
    <section class="card">
      <div class="card-head">
        <h3>联通通通 · AI 管理决策简报（隐患排查 · 故障治理 · 装维资源调度）</h3>
        <div style="display:flex;gap:8px;align-items:center;">
          <span class="head-meta">基于当前多日精准聚合数据，由通通在线引擎实时提炼管理视角决策建议</span>
          <button type="button" class="btn btn-sm btn-primary" id="btnGenAiExecReport">通通一键生成决策简报</button>
        </div>
      </div>
      <div class="card-body" id="aiExecReportHost">
        <div class="muted">点击右上角按钮，实时调用通通在线引擎结合本期环比、上月同期、城乡隐患与装维人员负荷生成可直接汇报给区公司领导的管理简报。</div>
      </div>
    </section>

    <section class="card">
      <div class="card-head">
        <h3>区县宽带区域障碍研判报告与整治清单导出</h3>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <div class="seg-group" id="repTypeSeg">
            <button type="button" data-daily="1" class="active">每日研判快报</button>
            <button type="button" data-daily="0">周期治理报告</button>
          </div>
          <button type="button" class="btn btn-sm btn-ghost" id="btnCopyBriefSummary">复制企微/微信群日报摘要</button>
          <button type="button" class="btn btn-sm btn-ghost" id="btnPrintReport">打印 / 另存 PDF</button>
          <a class="btn btn-sm btn-ghost" id="btnDownloadHtml" href="${buildReportUrl(true)}" download>下载 HTML 简报</a>
          <a class="btn btn-sm btn-primary" href="${excelUrl}" download>导出《区域整治清单.xlsx》</a>
        </div>
      </div>
      <div class="card-body">
        <iframe id="reportPreviewFrame" class="report-frame" src="${buildReportUrl(false)}" title="研判报告预览"></iframe>
      </div>
    </section>
  `;

  document.querySelectorAll("#repTypeSeg button").forEach((btn) => {
    btn.onclick = () => {
      daily = btn.dataset.daily === "1";
      document.querySelectorAll("#repTypeSeg button").forEach((b) => b.classList.toggle("active", b === btn));
      document.getElementById("reportPreviewFrame").src = buildReportUrl(false);
      document.getElementById("btnDownloadHtml").href = buildReportUrl(true);
    };
  });

  const renderExecBriefCard = (host, r, { upgrading = false } = {}) => {
    const copyPayload = [
      r.title,
      `【态势总览】${r.headline}`,
      "【趋势与同期异常】\n" + (r.trend_findings || []).map((x, i) => `${i + 1}. ${x}`).join("\n"),
      "【隐患排查与治理重点】\n" + (r.governance_priorities || []).map((x, i) => `${i + 1}. ${x}`).join("\n"),
      "【装维资源调度建议】\n" + (r.resource_scheduling || []).map((x, i) => `${i + 1}. ${x}`).join("\n"),
    ].join("\n\n");
    const isOnline = String(r.engine).includes("通通") || String(r.engine).includes("DeepSeek");
    host.innerHTML = `
      <div class="ai-panel" style="margin:0;">
        <div class="ai-panel-head">
          <strong>${esc(r.title)}</strong>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span class="badge ${isOnline ? "badge-closed" : "badge-early"}">${upgrading ? "本地速算 · 通通在线精写中..." : esc(r.engine)}</span>
            ${upgrading ? "" : '<span class="badge badge-closed">已自动嵌入下方打印/PDF日报</span>'}
            <button type="button" class="btn btn-sm btn-ghost" id="btnCopyExecBrief">复制汇报正文</button>
          </div>
        </div>
        <p><b>态势总览：</b>${esc(r.headline)}</p>
        <div class="grid-3" style="margin-top:8px;">
          <div class="lab-col">
            <h5>1. 多日趋势与历史同期异常</h5>
            <ul class="ai-list">${(r.trend_findings || []).map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
          </div>
          <div class="lab-col">
            <h5>2. 隐患排查与故障治理重点</h5>
            <ul class="ai-list">${(r.governance_priorities || []).map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
          </div>
          <div class="lab-col">
            <h5>3. 装维人员资源调度建议</h5>
            <ul class="ai-list">${(r.resource_scheduling || []).map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
          </div>
        </div>
      </div>
    `;
    document.getElementById("btnCopyExecBrief").onclick = () => copyText(copyPayload, "通通决策简报正文已复制");
  };

  document.getElementById("btnGenAiExecReport").onclick = async () => {
    const btn = document.getElementById("btnGenAiExecReport");
    const host = document.getElementById("aiExecReportHost");
    btn.disabled = true;
    btn.textContent = "通通撰写中...";
    try {
      // 渐进式响应：先瞬出本地速算版并刷新下方打印预览，再无缝升级为通通在线深度版
      const fastR = await apiPost("/api/ai/executive-report", { ...queryParams(), daily, use_llm: false });
      renderExecBriefCard(host, fastR, { upgrading: true });
      const onlineR = await apiPost("/api/ai/executive-report", { ...queryParams(), daily, use_llm: true });
      renderExecBriefCard(host, onlineR, { upgrading: false });
      const frame = document.getElementById("reportPreviewFrame");
      if (frame) frame.src = `${buildReportUrl(false)}&_ts=${Date.now()}`;
      toast("通通管理决策简报已生成并同步嵌入下方正式打印版日报", "ok");
    } catch (err) {
      host.innerHTML = `<div class="muted">生成失败：${esc(err.message)}</div>`;
      toast(err.message, "err");
    } finally {
      btn.disabled = false;
      btn.textContent = "通通一键生成决策简报";
    }
  };

  document.getElementById("btnPrintReport").onclick = () => {
    const frame = document.getElementById("reportPreviewFrame");
    if (frame && frame.contentWindow) frame.contentWindow.print();
  };

  document.getElementById("btnCopyBriefSummary").onclick = async () => {
    const dash = AppState.dashboard || (await apiGet("/api/dashboard", queryParams()));
    const focus = (dash.summary || []).filter((r) => r["预警级别"] === "重点预警");
    const watch = (dash.summary || []).filter((r) => r["预警级别"] === "关注");
    const lines = [
      `【宽带区域障碍研判通报｜截至 ${dash.as_of}（近${AppState.window_days}天）】`,
      `重点预警 ${focus.length} 组，关注 ${watch.length} 组（原15/30天单户统计在重点片区命中 ${dash.kpis.old_1530_hit_regions} 处）。`,
      ...focus.map(
        (r, i) =>
          `${i + 1}. [重点] ${r["区县"]}·${r["小区/村"]}（${r["城乡属性"]}）${r["故障类别"]} ${r["独立事件数"]}起（${r["已识别账号数"]}账号+${r["无账号事件"]}待核），线索：${r["疑似共性原因"]}，请 ${r["涉及处理人"]} 优先核查。`
      ),
      ...watch.slice(0, 3).map(
        (r) => `· [关注] ${r["小区/村"]} ${r["故障类别"]} ${r["独立事件数"]}起（${r["疑似共性原因"]}）`
      ),
      "注：所有线索均基于脱敏工单提取，最终原因以现场核实为准。",
    ];
    copyText(lines.join("\n"), "全区调度群通报文案已复制到剪贴板");
  };
}
