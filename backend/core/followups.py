"""未回单 / 缺原因按装维师傅一键催办分组 + 14列脱敏模拟障碍日报 Excel 样本生成器。"""
from __future__ import annotations

from io import BytesIO
from typing import Any

import openpyxl
from openpyxl.styles import Alignment, Font, PatternFill
import pandas as pd


def _is_missing_reason(val: Any) -> bool:
    if val is None or pd.isna(val):
        return True
    s = str(val).strip()
    return (not s) or s in {"—", "-", "无", "nan", "None"} or ("待补充" in s) or ("未知" in s)


def build_technician_followups(rec: pd.DataFrame, as_of: pd.Timestamp, window_days: int = 7) -> dict:
    """扫描当前滚动窗口内的「尚未回单」与「缺原因·待问一线」工单，按装维师傅分组并生成可直接粘群的催办/问询文案。"""
    if rec.empty:
        return {
            "summary": {"total_tickets": 0, "unclosed_count": 0, "missing_reason_count": 0, "technician_count": 0},
            "groups": [],
        }

    end = pd.Timestamp(as_of)
    win_start = end - pd.Timedelta(days=window_days)
    w = rec[
        (rec["occurred_at"] > win_start)
        & (rec["occurred_at"] <= end)
        & (~rec["exact_dup"])
        & (~rec["is_excluded"])
    ].copy()
    if w.empty:
        return {
            "summary": {"total_tickets": 0, "unclosed_count": 0, "missing_reason_count": 0, "technician_count": 0},
            "groups": [],
        }

    if "is_unclosed" in w.columns:
        unclosed_ser = w["is_unclosed"].fillna(False).astype(bool)
    elif "finished_at" in w.columns:
        unclosed_ser = w["finished_at"].isna()
    else:
        unclosed_ser = pd.Series(False, index=w.index)

    missing_ser = w["reason_raw"].map(_is_missing_reason) if "reason_raw" in w.columns else pd.Series(False, index=w.index)
    w["_unclosed"] = unclosed_ser
    w["_missing"] = missing_ser
    sub = w[w["_unclosed"] | w["_missing"]].sort_values("occurred_at", ascending=False)
    if sub.empty:
        return {
            "summary": {"total_tickets": 0, "unclosed_count": 0, "missing_reason_count": 0, "technician_count": 0},
            "groups": [],
        }

    if "is_timeout" in sub.columns:
        sub["_timeout"] = sub["is_timeout"].astype(str).isin(["是", "1", "True", "true", "超时"])
    else:
        sub["_timeout"] = False

    sub["_handler"] = sub["handler"].fillna("未指定").astype(str).str.strip().replace({"": "未指定"})

    groups = []
    for handler, g in sub.groupby("_handler"):
        tickets = []
        for _, r in g.head(20).iterrows():
            occ_s = pd.Timestamp(r["occurred_at"]).strftime("%m-%d %H:%M") if pd.notna(r.get("occurred_at")) else ""
            raw_rn = r.get("region_name")
            rname = str(raw_rn).strip() if (raw_rn is not None and pd.notna(raw_rn) and str(raw_rn).strip() not in {"", "nan", "None"}) else "未识别片区"
            raw_rid = r.get("region_id")
            rid_s = str(raw_rid).strip() if (raw_rid is not None and pd.notna(raw_rid) and str(raw_rid).strip() not in {"", "nan", "None"}) else ""
            uk = str(r.get("user_key")) if pd.notna(r.get("user_key")) and str(r.get("user_key")).strip() else "无账号"
            rsn = str(r.get("reason_raw")).strip() if pd.notna(r.get("reason_raw")) and str(r.get("reason_raw")).strip() else "—"
            stg = str(r.get("stage_raw")).strip() if pd.notna(r.get("stage_raw")) and str(r.get("stage_raw")).strip() else "—"
            raw_am = r.get("address_masked")
            addr_m = str(raw_am).strip() if (raw_am is not None and pd.notna(raw_am) and str(raw_am).strip() not in {"", "nan", "None"}) else rname
            tickets.append(
                {
                    "record_uid": str(r.get("record_uid") or ""),
                    "occurred_at": occ_s,
                    "region_id": rid_s,
                    "region_name": rname,
                    "fault_group": str(r.get("symptom") or ""),
                    "user_key": uk,
                    "address_masked": addr_m,
                    "reason_raw": rsn,
                    "stage_raw": stg,
                    "is_unclosed": bool(r["_unclosed"]),
                    "is_missing_reason": bool(r["_missing"]),
                    "is_timeout": bool(r["_timeout"]),
                }
            )

        n_unclosed = int(g["_unclosed"].sum())
        n_missing = int(g["_missing"].sum())
        n_timeout = int(g["_timeout"].sum())
        area_top = "、".join(g["region_name"].dropna().astype(str).value_counts().head(3).index.tolist()) or "—"

        lines = [
            f"@{handler} 师傅您好，近 {window_days} 天系统梳理到您名下有 {len(g)} 条待跟进工单"
            f"（尚未回单 {n_unclosed} 件 / 缺原因待核实 {n_missing} 件）："
        ]
        for idx, t in enumerate(tickets[:6], 1):
            tags = []
            if t["is_unclosed"]:
                tags.append("未回单")
            if t["is_missing_reason"]:
                tags.append("缺原因")
            if t["is_timeout"]:
                tags.append("超时")
            lines.append(f"{idx}) {t['occurred_at']} {t['region_name']}（{t['user_key']}）[{'/'.join(tags)}] 现状：{t['stage_raw']}")
        if len(g) > 6:
            lines.append(f"……另有 {len(g) - 6} 条，详见系统清单。")
        lines.append("麻烦处理后在群里简单回复具体故障原因（是否涉及村改施工/拆杆/农机无人机/老旧光衰），方便统筹做区域集中排查，辛苦！")

        groups.append(
            {
                "handler": handler,
                "total": int(len(g)),
                "unclosed_count": n_unclosed,
                "missing_reason_count": n_missing,
                "timeout_count": n_timeout,
                "primary_areas": area_top,
                "nudge_text": "\n".join(lines),
                "tickets": tickets,
            }
        )

    groups.sort(key=lambda x: (-x["timeout_count"], -x["missing_reason_count"], -x["unclosed_count"], x["handler"]))
    return {
        "summary": {
            "total_tickets": int(len(sub)),
            "unclosed_count": int(sub["_unclosed"].sum()),
            "missing_reason_count": int(sub["_missing"].sum()),
            "technician_count": len(groups),
        },
        "groups": groups,
    }


def build_sample_14col_excel() -> bytes:
    """生成 100% 合成的 14 列内网管厅风格模拟障碍日报 .xlsx（供评委与业务方 10 秒实测上传+脱敏拦截+预警聚合）。"""
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "每日障碍统计表"

    headers = [
        "序号", "处理人", "产品号码", "故障发生时间", "受理", "故障地点",
        "联系人", "联系人电话", "15", "30", "竣工时间", "阶段汇报", "故障原因", "超时",
    ]
    rows = [
        [1, "周师傅", "037188100001", "2026-12-18 09:15", "96480", "临港示范区营前镇前营村东广场FG17分光器02-01（测试3号楼101室）", "测试用户甲", "13900001001", 0, 0, "2026-12-18 11:30", "其他-皮线被刮断已重新熔接", "户线断，植保无人机打药扇叶刮断", "否"],
        [2, "周师傅", "037188100002", "2026-12-19 10:40", "10010", "临港示范区营前镇前营村村东头FG17分光器02-02（测试门前05户）", "测试用户乙", "13900001002", 0, 0, "2026-12-19 13:10", "其他-架空皮线断裂", "用户线断（农业无人机低空作业挂断）", "否"],
        [3, "郭亮", "3781204112928070003", "2026-12-20 14:20", "10010", "临港示范区营前镇前营村北街FG17分光器02-03", "测试用户丙", "13900001003", 0, 0, "2026-12-20 16:45", "其他-已重布皮线", "户线断，无人机飞防刮断入户线", "否"],
        [4, "郭亮", "037188100004", "2026-12-21 08:50", "96480", "临港示范区营前镇前营村村委旁FG17分光器02-04", "测试用户丁", "13900001004", 0, 0, "2026-12-21 11:00", "其他-户线断已修复", "尾纤断，无人机打药刮断", "否"],
        [5, "周师傅", "037188100005", "2026-12-22 15:10", "10010", "临港示范区营前镇前营村小学旁FG17分光器02-05", "测试用户戊", "13900001005", 0, 0, "", "已联系用户下午上门排查", "户线断", "否"],
        [6, "何平", "037188200006", "2026-12-20 11:05", "96480", "临港示范区大安乡南岗村主路FG04分光器01-01", "测试用户己", "13900001006", 0, 0, "2026-12-20 15:20", "其他-村改修下水道钩机挖断", "户线断，修下水道施工破坏", "否"],
        [7, "何平", "037188200007", "2026-12-21 16:30", "10010", "临港示范区大安乡南岗村西口FG04分光器01-02", "测试用户庚", "13900001007", 0, 0, "2026-12-21 19:00", "其他-村里拆电杆拉断多户皮线", "拆电杆粗暴施工扯断用户线", "否"],
        [8, "何平", "037188200008", "2026-12-22 10:15", "96480", "临港示范区大安乡南岗村北口FG04分光器01-03", "测试用户辛", "13900001008", 0, 0, "", "联系不上用户-待现场回访核实原因", "", "否"],
        [9, "孙浩然", "037188300009", "2026-12-21 19:40", "10010", "临港示范区滨河街道翠湖苑8号楼2单元302室 FG09", "测试用户壬", "13900001009", 0, 0, "2026-12-22 09:20", "其他-老旧小区光缆老化光衰-29dBm", "光大，老旧小区主干光路老化", "否"],
        [10, "孙浩然", "037188400010", "2026-12-22 09:30", "96480", "临港示范区南港街道清荷苑小区5号楼1单元201室", "测试用户癸", "13900001010", 0, 0, "2026-12-22 10:10", "其他-顺便推荐千兆升级", "随单营销", "否"],
        [11, "马振华", "037188400011", "2026-12-22 11:20", "10010", "临港示范区南港街道清荷苑小区2号楼3单元402室", "测试用户子", "13900001011", 0, 0, "2026-12-22 12:00", "其他-用户搬家不是故障", "用户需要办理移机，并不是故障", "否"],
        [12, "马振华", "037188400012", "2026-12-22 13:45", "10010", "临港示范区南港街道清荷苑小区6号楼2单元102室", "测试用户丑", "13900001012", 0, 0, "2026-12-22 14:30", "其他-用户自备路由断电已指导恢复", "路由器不通电", "否"],
    ]

    # 第1行：还原真实管厅导出的合并统计横幅
    ws.merge_cells("A1:N1")
    ws["A1"] = "2026-12-18 09:00 至 2026-12-22 18:00 障碍统计：共出障碍12件。目前尚未回单2件，超时0件。（合成脱敏测试样本）"
    ws["A1"].font = Font(bold=True, size=11)
    ws["A1"].alignment = Alignment(horizontal="center", vertical="center")
    ws["A1"].fill = PatternFill("solid", fgColor="D9EAD3")
    ws.row_dimensions[1].height = 24

    ws.append(headers)
    for col_idx in range(1, len(headers) + 1):
        c = ws.cell(row=2, column=col_idx)
        c.font = Font(bold=True)
        c.fill = PatternFill("solid", fgColor="EFEFEF")

    for r in rows:
        ws.append(r)

    # 强制产品号码列（第3列）按文本格式写入，还原真实表前导零与19位长号场景
    for row_idx in range(3, 3 + len(rows)):
        cell = ws.cell(row=row_idx, column=3)
        cell.number_format = "@"

    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()
