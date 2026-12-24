"""导出多 Sheet《区域性障碍预警汇总与批量整治清单.xlsx》以及政企红头风格可打印 HTML 日报/周期报告。"""
from __future__ import annotations

from html import escape as esc
from io import BytesIO
import pandas as pd


def export_summary_excel(
    summary_df: pd.DataFrame,
    records_df: pd.DataFrame,
    settings_dict: dict,
    dispositions: dict[str, dict] | None = None,
    workload: dict | None = None,
    followups: dict | None = None,
) -> bytes:
    dispositions = dispositions or {}
    workload = workload or {}
    followups = followups or {}
    buf = BytesIO()
    with pd.ExcelWriter(buf, engine="openpyxl") as writer:
        if not summary_df.empty:
            s_out = summary_df.copy()
            s_out["处置状态"] = [
                dispositions.get(f"{r['region_id']}||{r['故障类别']}", {}).get("status", "待核实")
                for _, r in s_out.iterrows()
            ]
            s_out["现场核实结论"] = [
                dispositions.get(f"{r['region_id']}||{r['故障类别']}", {}).get("verified_cause", "")
                for _, r in s_out.iterrows()
            ]
            s_out["处置备注"] = [
                dispositions.get(f"{r['region_id']}||{r['故障类别']}", {}).get("action_note", "")
                for _, r in s_out.iterrows()
            ]
            drop_cols = [c for c in ("region_id", "场景类型", "主原因标签") if c in s_out.columns]
            s_out.drop(columns=drop_cols).to_excel(writer, sheet_name="区域障碍预警汇总表", index=False)
        else:
            pd.DataFrame({"提示": ["当前窗口无预警记录"]}).to_excel(writer, sheet_name="区域障碍预警汇总表", index=False)

        if not summary_df.empty and not records_df.empty:
            alert_rids = set(
                summary_df[summary_df["预警级别"].isin(["重点预警", "关注", "苗头"])]["region_id"].tolist()
            )
            ev = records_df[
                records_df["region_id"].isin(alert_rids) & (~records_df["exact_dup"]) & (~records_df["is_excluded"])
            ].copy()
            keep = [
                c
                for c in [
                    "incident_id", "source", "occurred_at", "county", "town", "region_name",
                    "splitter_tag", "address_masked", "user_key", "handler", "rep_15", "rep_30",
                    "stage_raw", "reason_raw", "symptom", "cause", "cls_evidence",
                ]
                if c in ev.columns
            ]
            ev[keep].sort_values(["region_name", "occurred_at"], ascending=[True, False]).to_excel(
                writer, sheet_name="预警关联脱敏工单证据", index=False
            )

        wl_rows = workload.get("rows") or []
        if wl_rows:
            wl_df = pd.DataFrame(
                [
                    {
                        "装维人员": r.get("handler", ""),
                        "归属网格": r.get("grids", ""),
                        "窗口工单数": r.get("window_tickets", 0),
                        "区域候选单": r.get("regional_tickets", 0),
                        "线下补录单": r.get("manual_tickets", 0),
                        "尚未回单": r.get("unclosed_count", 0),
                        "超时单": r.get("timeout_count", 0),
                        "平均修复时长(h)": r.get("avg_repair_hours") if r.get("avg_repair_hours") is not None else "—",
                        "主要负责片区": r.get("primary_areas", ""),
                        "涉及预警片区": r.get("hotspot_areas", "无"),
                        "负荷评估": r.get("load_level", ""),
                        "推荐协防人选": r.get("support_partner", "") or "—",
                        "资源调度建议": r.get("dispatch_suggestion", ""),
                    }
                    for r in wl_rows
                ]
            )
            wl_df.to_excel(writer, sheet_name="装维负荷与排班建议", index=False)
        else:
            pd.DataFrame({"提示": ["当前窗口暂无装维负荷记录"]}).to_excel(writer, sheet_name="装维负荷与排班建议", index=False)

        fu_groups = followups.get("groups") or []
        fu_flat = []
        for g in fu_groups:
            for t in g.get("tickets") or []:
                tags = []
                if t.get("is_unclosed"):
                    tags.append("尚未回单")
                if t.get("is_missing_reason"):
                    tags.append("缺原因·待问一线")
                if t.get("is_timeout"):
                    tags.append("超时")
                fu_flat.append(
                    {
                        "责任装维": g.get("handler", ""),
                        "报修时间": t.get("occurred_at", ""),
                        "小区/村": t.get("region_name", ""),
                        "脱敏账号": t.get("user_key", ""),
                        "待办类型": " / ".join(tags) or "待核实",
                        "现状/阶段汇报": t.get("stage_raw", ""),
                        "当前故障原因": t.get("reason_raw", "—"),
                        "一键催办参考文案": g.get("nudge_text", ""),
                    }
                )
        if fu_flat:
            pd.DataFrame(fu_flat).to_excel(writer, sheet_name="未回单与缺原因催办清单", index=False)
        else:
            pd.DataFrame({"提示": ["当前窗口暂无未回单或缺失原因工单"]}).to_excel(writer, sheet_name="未回单与缺原因催办清单", index=False)

        cfg_df = pd.DataFrame([{"参数项": k, "当前配置值": str(v)} for k, v in settings_dict.items()])
        cfg_df.to_excel(writer, sheet_name="预警规则口径快照", index=False)
    return buf.getvalue()


def render_printable_report_html(
    insights: dict,
    summary_df: pd.DataFrame,
    settings_dict: dict,
    source_label: str,
    dispositions: dict[str, dict] | None = None,
    daily: bool = True,
    ai_report: dict | None = None,
    workload: dict | None = None,
    followups: dict | None = None,
) -> str:
    dispositions = dispositions or {}
    workload = workload or {}
    followups = followups or {}
    title = "通通哨兵 · 区县宽带区域隐患研判日报" if daily else f"通通哨兵 · 近 {insights['days']} 天宽带区域隐患治理周期报告"
    date_str = insights.get("last", "")
    periods = insights.get("periods", ["", "", "", ""])
    focus_df = summary_df[summary_df["预警级别"] == "重点预警"] if not summary_df.empty else pd.DataFrame()
    watch_df = summary_df[summary_df["预警级别"] == "关注"] if not summary_df.empty else pd.DataFrame()

    prior = insights.get("prior")
    delta_txt = "上期历史不足"
    if prior is not None:
        d = insights["total"] - prior
        delta_txt = f"较上期增加 {d} 起" if d > 0 else (f"较上期减少 {-d} 起" if d < 0 else "与上期持平")

    def _rows_html(df_sub: pd.DataFrame) -> str:
        if df_sub.empty:
            return '<tr><td colspan="8" style="text-align:center;color:#64748b;">本期暂无此类片区</td></tr>'
        trs = []
        for _, r in df_sub.iterrows():
            disp = dispositions.get(f"{r['region_id']}||{r['故障类别']}", {})
            st = disp.get("status", "待核实")
            urg_bits = []
            if int(r.get("今日新增", 0) or 0) > 0:
                urg_bits.append(f"<span style='color:#d91e2a;font-weight:700;'>今日+{int(r['今日新增'])}</span>")
            if int(r.get("连续预警天数", 0) or 0) >= 2:
                urg_bits.append(f"<span style='color:#b45309;font-weight:700;'>持续{int(r['连续预警天数'])}天</span>")
            if str(r.get("趋势标签") or "").strip():
                urg_bits.append(f"<span style='color:#6d28d9;font-weight:700;'>↗ {esc(str(r['趋势标签']))}</span>")
            urg_html = f"<div style='font-size:11px;margin-top:2px;'>{' · '.join(urg_bits)}</div>" if urg_bits else ""
            trs.append(
                f"<tr>"
                f"<td><strong>{esc(str(r['预警级别']))}</strong></td>"
                f"<td>{esc(str(r['区县']))} · {esc(str(r['乡镇/街道']))} · <b>{esc(str(r['小区/村']))}</b></td>"
                f"<td>{esc(str(r['城乡属性']))}</td>"
                f"<td>{esc(str(r['故障类别']))}</td>"
                f"<td><b>{r['独立事件数']}</b> 起（{r['已识别账号数']}账号 / {r['无账号事件']}待核）{urg_html}</td>"
                f"<td>{esc(str(r['疑似共性原因']))}</td>"
                f"<td>{esc(str(r['涉及处理人']))}</td>"
                f"<td>{esc(st)}</td>"
                f"</tr>"
                f"<tr class='adv-row'><td colspan='8'><b>排查建议：</b>{esc(str(r['整治建议']))}"
                + (f" ｜ <b>现场回填：</b>{esc(disp.get('verified_cause',''))} {esc(disp.get('action_note',''))}" if disp.get("verified_cause") or disp.get("action_note") else "")
                + "</td></tr>"
            )
        return "".join(trs)

    dim_causes = insights.get("dims", {}).get("疑似原因", [])[:8]
    cause_rows = "".join(
        f"<tr><td>{esc(str(r['名称']))}</td><td>{r['本期']}</td><td>{r['上期']}</td><td>{r['增量']}</td><td>{esc(str(r['环比']))}</td><td>{esc(str(r['走势']))}</td></tr>"
        for r in dim_causes
    )

    wl_sm = workload.get("summary") or {}
    wl_rows = (workload.get("rows") or [])[:12]
    wl_trs = "".join(
        f"<tr>"
        f"<td><b>{esc(str(r.get('handler', '')))}</b></td>"
        f"<td>{esc(str(r.get('grids', '—')))}</td>"
        f"<td><b>{r.get('window_tickets', 0)}</b> 单（含线下 {r.get('manual_tickets', 0)}）</td>"
        f"<td>未回 {r.get('unclosed_count', 0)} / 超时 {r.get('timeout_count', 0)}</td>"
        f"<td>{esc(str(r.get('hotspot_areas', '无')))}</td>"
        f"<td><b>{esc(str(r.get('load_level', '')))}</b></td>"
        f"<td>{esc(str(r.get('dispatch_suggestion', '')))}</td>"
        f"</tr>"
        for r in wl_rows
    )
    wl_pairs = wl_sm.get("dispatch_pairs") or []
    wl_pairs_txt = (
        " ｜ <b>建议点对点协防：</b>"
        + "；".join(
            f"抽调 {esc(str(p['from_handler']))}({esc(str(p['from_grid']))}) → 支援 {esc(str(p['to_handler']))}"
            for p in wl_pairs[:3]
        )
        if wl_pairs
        else ""
    )
    wl_meta = (
        f"共统计装维 <b>{wl_sm.get('total_handlers', 0)}</b> 人 ｜ 人均 <b>{wl_sm.get('avg_tickets', 0)}</b> 单 ｜ "
        f"高负荷/红区承压 <b style='color:#d91e2a;'>{wl_sm.get('overloaded', 0)}</b> 人 ｜ "
        f"有余力可抽调 <b style='color:#059669;'>{wl_sm.get('available_support', 0)}</b> 人{wl_pairs_txt}"
    )

    fu_sm = followups.get("summary") or {}
    fu_groups = (followups.get("groups") or [])[:12]
    fu_trs = []
    for g in fu_groups:
        sample_items = []
        for t in (g.get("tickets") or [])[:3]:
            t_tags = []
            if t.get("is_unclosed"):
                t_tags.append("未回单")
            if t.get("is_missing_reason"):
                t_tags.append("缺原因")
            sample_items.append(
                f"{esc(str(t.get('occurred_at', '')))} {esc(str(t.get('region_name', '')))}（{esc(str(t.get('user_key', '')))}）[<b>{'/'.join(t_tags) or '待核'}</b>] {esc(str(t.get('stage_raw', '')))}"
            )
        more_n = max(0, int(g.get("total", 0)) - 3)
        if more_n > 0:
            sample_items.append(f"……另有 {more_n} 条见明细表")
        fu_trs.append(
            f"<tr>"
            f"<td><b>{esc(str(g.get('handler', '')))}</b></td>"
            f"<td><b>{g.get('total', 0)}</b> 件</td>"
            f"<td>{g.get('unclosed_count', 0)} 件</td>"
            f"<td><b style='color:#d91e2a;'>{g.get('missing_reason_count', 0)}</b> 件</td>"
            f"<td>{esc(str(g.get('primary_areas', '—')))}</td>"
            f"<td style='font-size:12px;line-height:1.55;'>{'<br/>'.join(sample_items)}</td>"
            f"</tr>"
        )
    fu_meta = (
        f"涉及责任装维 <b>{fu_sm.get('technician_count', 0)}</b> 人 ｜ "
        f"尚未回单 <b>{fu_sm.get('unclosed_count', 0)}</b> 件 ｜ "
        f"缺原因待问一线 <b style='color:#d91e2a;'>{fu_sm.get('missing_reason_count', 0)}</b> 件"
    )

    ai_section_html = ""
    if ai_report and ai_report.get("headline"):
        eng = esc(str(ai_report.get("engine") or "通通在线"))
        hl = esc(str(ai_report.get("headline") or ""))
        tf_li = "".join(f"<li>{esc(str(x))}</li>" for x in (ai_report.get("trend_findings") or [])[:3])
        gp_li = "".join(f"<li>{esc(str(x))}</li>" for x in (ai_report.get("governance_priorities") or [])[:4])
        rs_li = "".join(f"<li>{esc(str(x))}</li>" for x in (ai_report.get("resource_scheduling") or [])[:3])
        ai_section_html = f"""
    <div style="border:2px solid #1e293b;border-left:5px solid #d91e2a;background:#fffdf7;padding:14px 16px;margin-bottom:20px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <strong style="font-size:15px;color:#0f172a;">通通 AI 管理决策总览（已融合本期多日趋势与装维负荷）</strong>
        <span style="font-size:11px;font-weight:700;background:#d7fbe8;border:1px solid #1e293b;padding:2px 7px;">{eng}</span>
      </div>
      <p style="margin:0 0 10px;font-size:13.5px;font-weight:600;color:#0f172a;line-height:1.6;">{hl}</p>
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:12px;font-size:12.5px;line-height:1.6;">
        <div><div style="font-weight:700;color:#165dff;margin-bottom:4px;">1. 趋势洞察</div><ul style="margin:0;padding-left:16px;">{tf_li}</ul></div>
        <div><div style="font-weight:700;color:#d91e2a;margin-bottom:4px;">2. 重点治理</div><ul style="margin:0;padding-left:16px;">{gp_li}</ul></div>
        <div><div style="font-weight:700;color:#059669;margin-bottom:4px;">3. 装维调度</div><ul style="margin:0;padding-left:16px;">{rs_li}</ul></div>
      </div>
    </div>"""

    return f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>{esc(date_str)} {esc(title)}</title>
<style>
  body {{ font-family: "Microsoft YaHei", "PingFang SC", sans-serif; color: #1e293b; background: #f8fafc; margin: 0; padding: 28px; }}
  .sheet {{ max-width: 1020px; margin: 0 auto; background: #fff; border: 1px solid #cbd5e1; padding: 36px 42px; }}
  .masthead {{ border-bottom: 3px solid #d91e2a; padding-bottom: 14px; margin-bottom: 20px; display: flex; justify-content: space-between; align-items: flex-end; }}
  .masthead h1 {{ margin: 0; font-size: 24px; color: #0f172a; letter-spacing: 0.02em; }}
  .masthead .tag {{ color: #d91e2a; font-weight: 700; font-size: 13px; margin-bottom: 4px; }}
  .masthead .meta {{ font-size: 13px; color: #475569; text-align: right; line-height: 1.6; }}
  .kpi-strip {{ display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 22px; }}
  .kpi {{ border: 1px solid #e2e8f0; border-top: 3px solid #165dff; padding: 12px 14px; background: #f8fafc; }}
  .kpi.danger {{ border-top-color: #d91e2a; }}
  .kpi small {{ display: block; color: #64748b; font-size: 12px; }}
  .kpi b {{ font-size: 24px; color: #0f172a; }}
  h2 {{ font-size: 16px; border-left: 4px solid #165dff; padding-left: 10px; margin: 22px 0 8px; color: #0f172a; }}
  .sec-note {{ font-size: 12.5px; color: #475569; margin: 0 0 10px; }}
  table {{ width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 14px; }}
  th, td {{ border: 1px solid #cbd5e1; padding: 8px 10px; text-align: left; vertical-align: top; }}
  th {{ background: #f1f5f9; color: #334155; font-weight: 600; }}
  .adv-row td {{ background: #f8fafc; color: #334155; font-size: 12px; }}
  .foot {{ margin-top: 22px; padding-top: 12px; border-top: 1px dashed #cbd5e1; font-size: 12px; color: #64748b; line-height: 1.7; }}
  @media print {{ body {{ background: #fff; padding: 0; }} .sheet {{ border: none; padding: 0; }} }}
</style>
</head>
<body>
  <div class="sheet">
    <div class="masthead">
      <div>
        <div class="tag" style="display:flex;align-items:center;gap:7px;"><svg viewBox="510 101 91 71" width="24" height="19" aria-hidden="true"><path fill="#E60027" d="M538.7,145.6l5.1-5l-4-4l4-4.1l-5.1-5l-4,4l-2.7-2.7c-4.2-4.2-11.2-4.2-15.4,0c-2.1,2.1-3.2,4.9-3.2,7.7c0,2.8,1,5.6,3.2,7.7c4.2,4.3,11.2,4.3,15.4,0c0.9-0.9,1.8-1.8,2.7-2.7L538.7,145.6z M527,139.2c-1.5,1.5-3.9,1.5-5.3,0c-0.7-0.7-1.1-1.7-1.1-2.6c0-1,0.4-2,1.1-2.7c1.5-1.5,3.9-1.5,5.3,0c1.2,1.2,2.6,2.7,2.6,2.7S528.2,138,527,139.2 M594.2,128.9c-4.2-4.2-11.2-4.2-15.4,0c-1.2,1.2-2.7,2.7-2.7,2.7l-4-4l-5,5l4,4.1l-4,4l5,5l4-4c0,0,1.5,1.4,2.7,2.7c4.3,4.3,11.2,4.3,15.4,0c2.1-2.1,3.2-4.9,3.2-7.7C597.4,133.8,596.3,131,594.2,128.9 M589.1,139.2c-1.5,1.5-3.8,1.5-5.3,0c-1.2-1.2-2.7-2.6-2.7-2.6s1.5-1.5,2.7-2.7c1.5-1.5,3.9-1.5,5.3,0c0.7,0.7,1.1,1.7,1.1,2.7C590.2,137.5,589.9,138.5,589.1,139.2 M560.5,136.6c0,0,11.9-11.9,13-13c4.3-4.3,4.3-11.2,0-15.4c-4.2-4.2-11.1-4.2-15.4,0c-1.7,1.7-2.6,2.7-2.6,2.7s-1-1-2.6-2.7c-4.3-4.2-11.2-4.2-15.4,0c-4.3,4.3-4.3,11.2,0,15.4l13.1,13c0,0-11.9,11.8-13.1,13c-4.3,4.3-4.3,11.2,0,15.4c4.3,4.2,11.2,4.2,15.4,0c1.7-1.7,2.6-2.7,2.6-2.7s1,1,2.6,2.7c4.3,4.2,11.2,4.2,15.4,0c4.3-4.3,4.3-11.2,0-15.4C572.4,148.4,560.5,136.6,560.5,136.6 M542.4,118.5c-1.4-1.5-1.4-3.8,0-5.3c1.5-1.4,3.9-1.4,5.3,0l2.7,2.7l-4,4l5,5.1l4-4l4,4l5-5.1l-4-4c0,0,1.2-1.3,2.7-2.7c1.5-1.4,3.8-1.4,5.3,0c1.5,1.5,1.5,3.8,0,5.3c-1.5,1.5-13.1,13.1-13.1,13.1S543.9,120,542.4,118.5 M568.5,160c-1.5,1.4-3.8,1.4-5.3,0c-1.4-1.4-2.7-2.7-2.7-2.7l4-4l-5-5l-4,4l-4-4l-5,5l4,4c0,0-1.3,1.2-2.7,2.7c-1.4,1.4-3.8,1.4-5.3,0c-1.4-1.5-1.4-3.9,0-5.3c1.5-1.5,13-13.1,13-13.1s11.5,11.6,13.1,13.1C570,156.1,570,158.5,568.5,160"/></svg><span>中国联通区县装维支撑 · 宽带区域性障碍智能预警</span></div>
        <h1>{esc(title)}</h1>
      </div>
      <div class="meta">
        <div>统计截止日：{esc(date_str)}</div>
        <div>统计周期：{esc(periods[0])}（{esc(source_label)}）</div>
        <div>预警口径：近 {settings_dict.get('window_days', 7)} 天 ≥ {settings_dict.get('focus_threshold', 5)} 起重点 / ≥ {settings_dict.get('watch_threshold', 3)} 起关注</div>
      </div>
    </div>

    <div class="kpi-strip">
      <div class="kpi danger"><small>重点预警片区</small><b>{len(focus_df)} 组</b></div>
      <div class="kpi"><small>关注监测片区</small><b>{len(watch_df)} 组</b></div>
      <div class="kpi"><small>近 {insights['days']} 天有效独立事件</small><b>{insights['total']} 起</b><small>{esc(delta_txt)}</small></div>
      <div class="kpi"><small>跨户账号覆盖</small><b>{insights['identified']} 户</b><small>另有 {insights['missing']} 起无账号待核</small></div>
    </div>
{ai_section_html}
    <h2>一、重点与关注区域性隐患清单</h2>
    <table>
      <thead><tr><th>级别</th><th>所属区域</th><th>城乡</th><th>故障大类</th><th>事件规模</th><th>疑似共性原因(待核)</th><th>涉及处理人</th><th>处置状态</th></tr></thead>
      <tbody>{_rows_html(pd.concat([focus_df, watch_df], ignore_index=True) if (not focus_df.empty or not watch_df.empty) else pd.DataFrame())}</tbody>
    </table>

    <h2>二、疑似共性原因多期走势（本期 vs 上期）</h2>
    <table>
      <thead><tr><th>疑似原因</th><th>本期</th><th>上期</th><th>增量</th><th>环比</th><th>走势判断</th></tr></thead>
      <tbody>{cause_rows or '<tr><td colspan="6" style="text-align:center;color:#64748b;">暂无趋势数据</td></tr>'}</tbody>
    </table>

    <h2>三、装维人员负荷评估与资源调度建议</h2>
    <p class="sec-note">{wl_meta}</p>
    <table>
      <thead><tr><th>装维人员</th><th>归属网格</th><th>窗口单量</th><th>未回单/超时</th><th>涉及预警片区</th><th>负荷评估</th><th>资源调度建议</th></tr></thead>
      <tbody>{wl_trs or '<tr><td colspan="7" style="text-align:center;color:#64748b;">当前窗口暂无装维负荷记录</td></tr>'}</tbody>
    </table>

    <h2>四、尚未回单与缺原因待核实清单（供班组催办）</h2>
    <p class="sec-note">{fu_meta}</p>
    <table>
      <thead><tr><th>责任装维</th><th>待跟进</th><th>尚未回单</th><th>缺原因</th><th>高频片区</th><th>重点待办明细（报修时间/片区/现状）</th></tr></thead>
      <tbody>{"".join(fu_trs) or '<tr><td colspan="6" style="text-align:center;color:#64748b;">当前窗口暂无未回单或缺失原因工单</td></tr>'}</tbody>
    </table>

    <div class="foot">
      <div><b>口径与合规说明：</b>本报告已自动剔除“随单营销/移机/不会选电视”等非故障单，默认分离个人路由器与自愈恢复单；所有统计均基于脱敏宽带账号与小区/村级地址，不包含联系人姓名、电话及户级门牌。疑似共性原因仅作辅助排查提示，最终根因须由一线装维现场核实确认。</div>
    </div>
  </div>
</body>
</html>"""
