"""V5 核心引擎与接口全链路回归测试。"""
from __future__ import annotations

from io import BytesIO
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

from fastapi.testclient import TestClient
import openpyxl
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.app import app
from backend.core.address import auto_parse_admin_address, extract_region, mask_account, mask_address
from backend.core.classify import classify
from backend.core.deepseek_advisor import analyze_free_text, parse_dispatch_text
from backend.core.ledger import OpsLedger
from backend.core.mapping import apply_mapping, guess_mapping, read_tabular_smart
from backend.core.mockgen import build_daying_case, build_demo_dataset
from backend.core.pipeline import Settings, build_research_analytics, run_all, summarize
from backend.core.regions_data import REGIONS


def test_account_leading_zero_and_no_mask_collision():
    m1, h1 = mask_account("037111115678")
    m2, h2 = mask_account("037122225678")
    assert m1 == "0371****5678"
    assert m2 == "0371****5678"
    assert h1 != h2  # 同掩码不同真实账号，哈希不碰撞

    # Excel 偶发 .0 浮点后缀修复
    m3, _ = mask_account("037111115678.0")
    assert m3 == "0371****5678"


def test_excel_banner_and_pii_never_persisted():
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append(["2026-12-22 障碍统计：共出障碍2件"])
    ws.append(["序号", "处理人", "产品号码", "故障发生时间", "故障地点", "联系人", "联系人电话", "15", "30", "阶段汇报", "故障原因"])
    ws.append([1, "张师傅", "037100001234", "2026-12-22 09:00", "临港示范区营前镇前营村3号楼2单元501室 FG17", "张三保密", "13912345678", 0, 0, "现场检修", "拆电杆扯断户线"])
    buf = BytesIO()
    wb.save(buf)
    buf.seek(0)

    raw, banner = read_tabular_smart(buf, "test.xlsx")
    assert "障碍统计" in banner
    mp = guess_mapping(list(raw.columns))
    frame, errs, audit = apply_mapping(raw, mp, "障碍统计表", "B1")
    assert not errs
    assert frame.iloc[0]["user_key"] == "0371****1234"
    assert "联系人" in audit["dropped_sensitive_columns"]
    assert "联系人电话" in audit["dropped_sensitive_columns"]

    with TemporaryDirectory() as td:
        db_file = Path(td) / "test.sqlite3"
        lg = OpsLedger(db_file)
        lg.save_local(frame, [], REGIONS, {}, set())
        raw_bytes = db_file.read_bytes()
        assert b"13912345678" not in raw_bytes
        assert "张三保密".encode("utf-8") not in raw_bytes
        assert "501室".encode("utf-8") not in raw_bytes


def test_classification_and_same_name_village_guard():
    assert classify("随单营销，顺便推荐千兆").is_excluded is True
    c1 = classify("村里修下水道拆电杆拉断户线")
    assert c1.symptom == "户线断(入户光路)" and "施工" in c1.cause
    c2 = classify("大型收割机过村口挂断架空皮线")
    assert c2.symptom == "户线断(入户光路)" and "农机" in c2.cause
    c3 = classify("老旧小区光缆老化光衰超标")
    assert c3.symptom == "主干/配线光路故障" and "老化" in c3.cause

    # 跨县同名村防串区
    ar_ambig = extract_region("王庄村村口东侧", REGIONS)
    assert ar_ambig.region_id is None and ar_ambig.status == "待复核"
    ar_ok = extract_region("白石县石门镇王庄村村口东侧", REGIONS)
    assert ar_ok.region_id is not None and ar_ok.county == "白石县"


def test_demo_and_daying_alerts_and_research_funnel():
    s = Settings(window_days=7, watch_threshold=3, focus_threshold=5)
    raw, _, truth = build_demo_dataset()
    rec, inc = run_all(raw, s, regions=REGIONS)
    sm = summarize(inc, rec, s, pd.Timestamp("2026-12-22 23:59:59"))
    focus_names = set(sm[sm["预警级别"] == "重点预警"]["小区/村"].tolist())
    assert {"前营村", "南岗村", "翠湖苑"}.issubset(focus_names)
    # 清荷苑防误报对照：仅标关注，不进重点
    assert "清荷苑小区" not in focus_names

    research = build_research_analytics(rec, inc, s, pd.Timestamp("2026-12-22 23:59:59"), truth=truth)
    assert len(research["funnel"]) == 5
    assert len(research["sensitivity_matrix"]) == 4
    assert research["avg_lead_days"] is not None and research["avg_lead_days"] > 0

    raw_d, _, regs_d, _ = build_daying_case()
    rec_d, inc_d = run_all(raw_d, s, regions=regs_d)
    sm_d = summarize(inc_d, rec_d, s, pd.Timestamp("2026-12-22 23:59:59"))
    assert sm_d.iloc[0]["小区/村"] == "大营村"
    assert sm_d.iloc[0]["独立事件数"] == 7
    assert sm_d.iloc[0]["预警级别"] == "重点预警"


def test_offline_dispatch_parse_and_text_lab():
    parsed = parse_dispatch_text("前营村东头今天又断了两户皮线，张师傅说无人机打药刮的", REGIONS, "2026-12-22", use_llm=False)
    assert len(parsed["items"]) == 2
    assert parsed["items"][0]["region_id"] is not None

    lab = analyze_free_text("不是施工挖断，而是大型收割机挂断入户线", use_llm=False)
    assert lab["rule_engine"]["symptom"] == "户线断(入户光路)"
    assert lab["offline_tfidf"]["clue_label"] == "农机收割/车辆剐挂"


def test_fastapi_endpoints():
    client = TestClient(app)
    assert client.get("/api/health").status_code == 200
    assert client.get("/").status_code == 200

    dash = client.get("/api/dashboard?workspace=demo&window_days=7&focus_threshold=5")
    assert dash.status_code == 200
    body = dash.json()
    assert body["kpis"]["focus_regions"] >= 3
    assert len(body["summary"]) > 0

    first = body["summary"][0]
    ev = client.get(f"/api/region/evidence?workspace=demo&region_id={first['region_id']}&fault_group={first['故障类别']}")
    assert ev.status_code == 200
    assert len(ev.json()["tickets"]) > 0

    assert client.get("/api/analytics?workspace=demo").status_code == 200
    an = client.get("/api/analytics?workspace=demo").json()
    assert "workload" in an and len(an["workload"]["rows"]) > 0
    assert client.get("/api/research?workspace=demo").status_code == 200
    assert client.get("/api/report/html?workspace=demo&daily=true").status_code == 200

    ask = client.post("/api/ai/ask", json={"workspace": "demo", "question": "近7天重点片区有哪些？", "use_llm": False})
    assert ask.status_code == 200 and len(ask.json()["answer"]) > 10

    er = client.post("/api/ai/executive-report", json={"workspace": "demo", "daily": True, "use_llm": False})
    assert er.status_code == 200 and len(er.json()["resource_scheduling"]) > 0

    xl = client.get("/api/export/excel?workspace=demo")
    assert xl.status_code == 200
    assert len(xl.content) > 2000

    assert client.get("/mobile").status_code == 200
    qr = client.get("/api/mobile/qr?workspace=demo&window_days=7")
    assert qr.status_code == 200
    assert "<svg" in qr.json()["svg"] and "/mobile?" in qr.json()["url"]

    # 新增：按装维师傅一键催办接口、14列模拟测试Excel下载、以及AI简报嵌入正式HTML日报
    fu = client.get("/api/followups?workspace=demo&window_days=7")
    assert fu.status_code == 200
    fu_body = fu.json()
    assert fu_body["summary"]["technician_count"] > 0 and "师傅" in fu_body["groups"][0]["nudge_text"]

    sample_xl = client.get("/api/sample/excel")
    assert sample_xl.status_code == 200 and len(sample_xl.content) > 3000
    raw_s, banner_s = read_tabular_smart(BytesIO(sample_xl.content), "sample.xlsx")
    assert "障碍统计" in banner_s and len(raw_s) == 12
    frame_s, errs_s, aud_s = apply_mapping(raw_s, guess_mapping(list(raw_s.columns)), "障碍统计表", "S1")
    assert not errs_s and "联系人" in aud_s["dropped_sensitive_columns"] and "联系人电话" in aud_s["dropped_sensitive_columns"]

    # 前面已调用 /api/ai/executive-report，正式 HTML 日报应自动嵌入 AI 决策总览块
    rep_with_ai = client.get("/api/report/html?workspace=demo&daily=true&include_ai=true")
    assert rep_with_ai.status_code == 200 and "通通 AI 管理决策总览" in rep_with_ai.text


def test_adaptive_address_and_real_table_edge_cases():
    # 重复县名/村名自动归一化 & 零配置识别未建档村落
    p1 = auto_parse_admin_address("虚拟省示范市新阳县新阳县石桥镇大李村大李村广场FG04大李03-02")
    assert p1 is not None
    assert p1["county"] == "新阳县"
    assert p1["town"] == "石桥镇"
    assert p1["region_name"] == "大李村"
    assert p1["scene_type"] == "rural"

    # 孤立村名（缺区县和乡镇）禁止盲目自动建档，防同名村串区
    assert auto_parse_admin_address("王庄村村口东侧") is None

    # 19 位超长产品号码脱敏不出错
    m_long, h_long = mask_account("3781204112928074229")
    assert m_long == "3781****4229" and h_long is not None

    # 门前地标/户号脱敏
    masked = mask_address("虚拟市东区新河乡北赵村张某门前05户 FG02")
    assert "门前" not in masked and "05户" not in masked and "FG02" in masked


def test_daying_supplement_merge_no_uid_crash():
    """回归：补录非系统台账合并到无预设 record_uid 的基础表后，聚合不抛 TypeError 且独立事件数正确递增。"""
    s = Settings(window_days=7, watch_threshold=3, focus_threshold=5)
    base_df, _, regs_d, _ = build_daying_case()
    with TemporaryDirectory() as td:
        lg = OpsLedger(Path(td) / "sup.sqlite3")
        inserted = lg.append_supplement_records(
            "daying",
            [
                {
                    "occurred_at": "2026-12-22 17:10",
                    "address": "示例区示例乡大营村 FG17",
                    "region_id": "CASE_DY01",
                    "handler": "周师傅",
                    "reason_raw": "植保无人机打药扇叶刮断皮线",
                    "stage_raw": "装维群口述补录（未进工单系统）",
                },
                {
                    "occurred_at": "2026-12-22 17:25",
                    "address": "示例区示例乡大营村 FG17",
                    "region_id": "CASE_DY01",
                    "handler": "周师傅",
                    "reason_raw": "植保无人机打药扇叶刮断皮线",
                    "stage_raw": "装维群口述补录（未进工单系统）",
                },
            ],
            regs_d,
        )
        assert inserted == 2
        ov = lg.read_overrides("daying")
        merged = pd.concat([base_df, ov["extra_records"]], ignore_index=True)
        rec, inc = run_all(merged, s, regions=regs_d)
        sm = summarize(inc, rec, s, pd.Timestamp("2026-12-22 23:59:59"))
        assert sm.iloc[0]["小区/村"] == "大营村"
        assert int(sm.iloc[0]["独立事件数"]) == 9


def test_local_isolation_and_single_batch_delete(monkeypatch):
    """回归：本地真实历史库默认零假片区，上传 14 列样本仅建档真实涉及片区，按批次撤销后完整清理。"""
    import backend.app as app_mod

    with TemporaryDirectory() as td:
        tmp_ledger = OpsLedger(Path(td) / "local_iso.sqlite3")
        monkeypatch.setattr(app_mod, "ledger", tmp_ledger)
        app_mod._bump_data("local")

        client = TestClient(app)
        # 1) 空本地库绝不混入 42 个演示假片区
        bs0 = client.get("/api/bootstrap?workspace=local").json()
        assert bs0["regions"] == []
        dash0 = client.get("/api/dashboard?workspace=local").json()
        assert dash0["kpis"]["total_records"] == 0
        assert dash0["spatial_map"]["nodes"] == []

        # 2) 上传内置 14 列测试样本（仅含 4 个片区）
        xl_bytes = client.get("/api/sample/excel").content
        prev = client.post(
            "/api/import/preview",
            files={"file": ("sample_14col.xlsx", xl_bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
            data={"source": "障碍统计表"},
        )
        assert prev.status_code == 200
        pbody = prev.json()
        commit = client.post(
            "/api/import/commit",
            json={"token": pbody["token"], "source": "障碍统计表", "mapping": pbody["guessed_mapping"]},
        )
        assert commit.status_code == 200
        bid = commit.json()["batch_id"]
        assert commit.json()["inserted"] == 12

        bs1 = client.get("/api/bootstrap?workspace=local").json()
        assert len(bs1["regions"]) == 4  # 仅导入涉及的 4 个片区，而非 42 个

        # 3) 按批次撤销后记录与未引用片区同步清空
        del_resp = client.post("/api/batches/delete", json={"batch_id": bid})
        assert del_resp.status_code == 200
        assert del_resp.json()["removed_rows"] == 12
        assert del_resp.json()["remaining_rows"] == 0
        bs2 = client.get("/api/bootstrap?workspace=local").json()
        assert bs2["regions"] == []


def test_missing_reason_inline_fill_urgency_and_full_deliverables(monkeypatch):
    """回归：演示库含缺原因工单且支持原位回填重算 + 今日新增/连续预警天数 + 正式日报/Excel 含装维调度与催办清单。"""
    import backend.app as app_mod

    with TemporaryDirectory() as td:
        tmp_ledger = OpsLedger(Path(td) / "demo_fill.sqlite3")
        monkeypatch.setattr(app_mod, "ledger", tmp_ledger)
        app_mod._bump_data("demo")

        client = TestClient(app)

        # 1) 紧迫度字段（今日新增 + 连续预警天数）
        dash = client.get("/api/dashboard?workspace=demo&window_days=7&focus_threshold=5").json()
        qy = next(r for r in dash["summary"] if r["小区/村"] == "前营村" and r["预警级别"] == "重点预警")
        assert int(qy["今日新增"]) >= 1
        assert int(qy["连续预警天数"]) >= 3
        qy_cnt_before = int(qy["独立事件数"])
        qy_node = next(n for n in dash["spatial_map"]["nodes"] if n["region_name"] == "前营村")
        assert int(qy_node["today_new"]) >= 1 and int(qy_node["active_days"]) >= 3

        # 2) 缺原因工单非空，且 KPI 与催办接口严格对齐
        fu = client.get("/api/followups?workspace=demo&window_days=7").json()
        assert fu["summary"]["missing_reason_count"] >= 5
        assert dash["kpis"]["missing_reason_window"] == fu["summary"]["missing_reason_count"]
        assert dash["kpis"]["unclosed_window"] == fu["summary"]["unclosed_count"]

        # 3) 在催办弹窗中原位回填「前营村」一条缺原因工单 -> 自动归类为户线断且前营村独立事件 +1
        target_tk = next(
            t for g in fu["groups"] for t in g["tickets"] if t["is_missing_reason"] and t["region_name"] == "前营村"
        )
        fill = client.post(
            "/api/followups/fill-reason",
            json={
                "workspace": "demo",
                "record_uid": target_tk["record_uid"],
                "reason_raw": "户线断，植保无人机打药扇叶刮断",
            },
        )
        assert fill.status_code == 200
        assert fill.json()["symptom"] == "户线断(入户光路)"
        assert fill.json()["is_regional_cand"] is True

        fu2 = client.get("/api/followups?workspace=demo&window_days=7").json()
        assert fu2["summary"]["missing_reason_count"] == fu["summary"]["missing_reason_count"] - 1
        dash2 = client.get("/api/dashboard?workspace=demo&window_days=7&focus_threshold=5").json()
        qy2 = next(r for r in dash2["summary"] if r["小区/村"] == "前营村" and r["预警级别"] == "重点预警")
        assert int(qy2["独立事件数"]) == qy_cnt_before + 1

        # 4) 正式 HTML 日报 & Excel 交付物补齐「装维资源调度」与「未回单/缺原因催办清单」
        rep_html = client.get("/api/report/html?workspace=demo&daily=true").text
        assert "三、装维人员负荷评估与资源调度建议" in rep_html
        assert "四、尚未回单与缺原因待核实清单" in rep_html
        assert "持续" in rep_html and "今日+" in rep_html

        xl_resp = client.get("/api/export/excel?workspace=demo")
        assert xl_resp.status_code == 200
        wb = openpyxl.load_workbook(BytesIO(xl_resp.content))
        assert {"区域障碍预警汇总表", "预警关联脱敏工单证据", "装维负荷与排班建议", "未回单与缺原因催办清单", "预警规则口径快照"}.issubset(
            set(wb.sheetnames)
        )


def test_workload_support_pairs_trend_tags_and_geo_anchors():
    """回归：装维负荷四档分层且 1 对 1 排他配对 + 老旧小区三期连升标签 + 郑州镇街静态地理锚点。"""
    client = TestClient(app)

    # 1) 永和花园「三期连升」直出首页汇总表与地图节点
    dash = client.get("/api/dashboard?workspace=demo&window_days=7&focus_threshold=5").json()
    yh = next(r for r in dash["summary"] if r["小区/村"] == "永和花园")
    assert yh["趋势标签"] == "三期连升"
    yh_node = next(n for n in dash["spatial_map"]["nodes"] if n["region_name"] == "永和花园")
    assert yh_node["trend_tag"] == "三期连升"

    # 2) 装维负荷存在真实可抽调机动人手，且点对点支援 1 对 1 不重复派工
    an = client.get("/api/analytics?workspace=demo&window_days=7&focus_threshold=5").json()
    wl_sm = an["workload"]["summary"]
    assert wl_sm["available_support"] >= 3
    pairs = wl_sm["dispatch_pairs"]
    assert len(pairs) >= 3
    from_handlers = [p["from_handler"] for p in pairs]
    assert len(from_handlers) == len(set(from_handlers))  # 绝不把同一位师傅同时派去两个红区

    # 3) 郑州航空港区真实地名自动建档带合理镇街经纬度锚点
    p_dy = auto_parse_admin_address("河南省郑州市航空港经济综合实验区大营镇大营村大东广场FG17分光器01-02")
    assert p_dy is not None and 34.45 <= p_dy["lat"] <= 34.60 and 113.80 <= p_dy["lng"] <= 113.95
    p_zm = auto_parse_admin_address("河南省郑州市中牟县八岗镇李庄村东口FG04")
    assert p_zm is not None and 34.50 <= p_zm["lat"] <= 34.78 and 113.90 <= p_zm["lng"] <= 114.05
    assert (p_dy["lat"], p_dy["lng"]) != (p_zm["lat"], p_zm["lng"])



