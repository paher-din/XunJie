"""Select local assistant evidence before ranking and fit the final generation prompt."""
import re

import numpy as np


RECEIPT_ID = re.compile(r"(?<![A-Z0-9_-])[RI]-[A-Z0-9]+(?:-[A-Z0-9]+)*(?![A-Z0-9_-])", re.I)
REVISION = re.compile(r"(?<![A-Z0-9])V\d+(?![A-Z0-9])", re.I)
BATCH = re.compile(r"(?<![A-Z0-9])B\d+(?![A-Z0-9])", re.I)
CONTEXT_KEYS = {"student_id", "activity_id", "scope", "revision", "source_id"}
RECEIPT_STAGES = {"executed", "compiled_only"}


def _meta(item):
    return item.get("meta") or {}


def _is_receipt(item):
    return _meta(item).get("stage") in RECEIPT_STAGES


def _activity_name(item):
    # Older indexes only publish the activity label in the formatted receipt title.
    parts = item.get("title", "").split(" · ")
    if len(parts) < 2 or parts[0] != _meta(item).get("scope"):
        return ""
    return re.sub(r"\s+V\d+$", "", parts[1]).strip()


def select_candidates(question, items, *, context=None):
    """Apply trusted context first. A missing field cannot satisfy a supplied filter."""
    context = {} if context is None else context
    if not isinstance(context, dict) or context.keys() - CONTEXT_KEYS:
        raise ValueError("未知的证据范围")
    if not all(isinstance(v, str) and v.strip() for v in context.values()):
        raise ValueError("证据范围须使用非空标识")
    candidates = []
    for item in items:
        meta = _meta(item)
        if meta.get("student_id") and "student_id" not in context:
            continue
        if all(v == meta.get(k) or (k == "source_id" and v == item["id"])
               for k, v in context.items()):
            candidates.append(item)

    identifiers = {s.upper() for s in RECEIPT_ID.findall(question)}
    revisions = {s.upper() for s in REVISION.findall(question)}
    batches = {s.upper() for s in BATCH.findall(question)}
    scopes = {scope for scope in ("练习组", "示例组") if scope in question}
    # Public documentation often mentions versions. Only interpret V/B labels within a receipt lookup.
    receipt_query = identifiers or scopes or batches or any(
        word in question for word in ("回执", "实测", "实际运行", "主练习"))
    if not receipt_query:
        return candidates
    receipts = [item for item in candidates if _is_receipt(item)]
    if not receipts and not (identifiers or revisions or batches or scopes) and all(
        "stage" not in _meta(item) for item in candidates
    ):
        # Existing single-user personal note/ledger indexes carry no course metadata.
        return candidates
    activities = {label for item in receipts if (label := _activity_name(item)) and label in question}
    # A named activity in a receipt query must still constrain lookup if the index lacks it.
    activities.update(re.findall(r"「([^」]+)」\s*(?=作业批次|练习组|示例组|主练习)", question))
    photos_only = any(word in question for word in ("回执图", "截图", "图片证据"))
    matches = []
    matched_batches = set()
    for item in receipts:
        meta = _meta(item)
        if identifiers and item["id"].upper() not in identifiers:
            continue
        if scopes and meta.get("scope") not in scopes:
            continue
        if revisions and str(meta.get("revision", "")).upper() not in revisions:
            continue
        if activities and _activity_name(item) not in activities:
            continue
        doc_batches = set(BATCH.findall(item["id"].upper() + " " + item.get("title", "").upper()))
        if batches and not batches.intersection(doc_batches):
            continue
        if "主练习" in question and doc_batches:
            continue
        if photos_only and item.get("kind") != "photo":
            continue
        matches.append(item)
        matched_batches.update(doc_batches)
    if identifiers and {r["id"].upper() for r in matches} != identifiers:
        return []
    if revisions and {str(_meta(r).get("revision", "")).upper() for r in matches} != revisions:
        return []
    if scopes and {_meta(r).get("scope") for r in matches} != scopes:
        return []
    if batches - matched_batches:
        return []
    return matches


def _visible(item):
    return {k: v for k, v in item.items() if k not in ("vector", "content", "_row")}


def rank_candidates(items, matrix, query_vector, top_k):
    if not items:
        return []
    rows = [item["_row"] for item in items]
    vector = np.asarray(query_vector, dtype=np.float64)
    if len(rows) < len(matrix) // 4:
        scores = np.einsum("ij,j->i", matrix[rows], vector)
    else:
        scores = np.einsum("ij,j->i", matrix, vector)[rows]
    # Keep legacy four-decimal scores and input order for ties.
    ranked = sorted(zip(items, (round(float(s), 4) for s in scores)), key=lambda pair: pair[1], reverse=True)
    cutoff = max(0.55, ranked[0][1] * 0.85)
    kept = [dict(item, score=score) for item, score in ranked[:top_k] if score >= cutoff]
    item, score = ranked[0]
    return kept or [dict(item, score=score)]


def exact_lookup(question, candidates):
    """Answer a raw measurement/status lookup only; pass reasoning questions on to generation."""
    if not candidates:
        return "此范围内没有匹配的证据，请核对回执编号、组别、批次和版本。", []
    if not all(_is_receipt(item) for item in candidates):
        return None
    if any(word in question for word in ("为什么", "为何", "解释", "推导", "对比", "对照", "比较",
                                        "建议", "下一步", "怎么", "如何", "计算", "帮我算", "原因", "排查",
                                        "总结", "汇总", "分析", "预测", "复算", "是否正确")):
        return None
    status = any(s in question for s in ("执行了吗", "实际运行", "运行了吗", "运行状态", "有实测"))
    read = "实测" in question or "进位写" in question or "Cout" in question
    if not status and not read:
        return None
    distinct = {}
    for item in candidates:
        m = _meta(item)
        # A photo and its text receipt refer to the same run. Version and scope remain part of its identity.
        key = (m.get("student_id"), m.get("activity_id"), m.get("scope"), m.get("revision"),
               m.get("source_id") or item["id"])
        if key not in distinct or item.get("kind") == "note":
            distinct[key] = item
    if len(distinct) != 1:
        return "有多份回执符合条件，请指定活动、组别、批次、版本或回执编号。", []
    item = next(iter(distinct.values()))
    evidence = [_visible(item)]
    meta = _meta(item)
    reference = f"{item['id']}（{meta.get('scope', '')} {meta.get('revision', '')}）"
    if meta["stage"] == "compiled_only":
        return f"{reference} 仅编译通过，尚未执行，没有实测值。[1]", evidence
    # Bound the field by the real receipt format. Arbitrary free text can still go through the model.
    measured = re.search(r"(?:^| · )实测输出 (.+?) · 回执编号 ", item.get("text", ""))
    if not measured:
        return None
    result = measured[1]
    if "输出格式为 F/Cout" in item["text"] and re.fullmatch(r"[01]+/[01]", result):
        bits, carry = result.split("/")
        result = f"F={bits}，Cout={carry}"
    return f"{reference} 已执行，实测输出为 {result}。[1]", evidence


def _prompt(question, evidence, check):
    lines = ["只用下列本地记录回答，保留单位和版本，引用编号如 [1]。缺少依据时说明缺项。"]
    if check:
        lines.append(f"本地流水核对：{check['count']} 笔合计 {check['amount']} 元。")
    for index, item in enumerate(evidence, 1):
        meta = _meta(item)
        labels = [item["id"], meta.get("source_id"), meta.get("scope"), meta.get("revision"), item.get("title")]
        header = " · ".join(dict.fromkeys(str(s) for s in labels if s))
        lines.append(f"[{index}] {header}\n{item.get('text', '')}")
    lines.append(f"学生问题：{question}")
    return "\n\n".join(lines)


def assemble_evidence(question, ranked_items, *, count_tokens, max_input_tokens=1024, check=None):
    """Fit whole ranked records to a deployed tokenizer's full chat-template token count."""
    selected, seen = [], set()
    ranked_items = list(ranked_items)
    def record_key(item):
        meta = _meta(item)
        return (meta.get("student_id"), meta.get("activity_id"), meta.get("scope"), meta.get("revision"),
                (meta.get("source_id") if _is_receipt(item) else None) or item["id"])

    # The common case fits in a single tokenizer call including the chat template.
    for item in ranked_items:
        key = record_key(item)
        if key not in seen:
            selected.append(_visible(item))
            seen.add(key)
            if len(selected) == 3 and not check:
                break
    if selected and (not check or sum(item["kind"] == "ledger" for item in selected) == check["count"]):
        full = _prompt(question, selected, check)
        count = count_tokens(full)
        if count <= max_input_tokens:
            return full, selected, count
    selected, seen = [], set()
    prompt = _prompt(question, selected, check)
    count = count_tokens(prompt)
    if count > max_input_tokens:
        raise ValueError("问题和提示已超过输入预算，请选取需要回答的片段。")
    for item in ranked_items:
        key = record_key(item)
        if key in seen:
            continue
        record = _visible(item)
        trial = _prompt(question, [*selected, record], check)
        trial_count = count_tokens(trial)
        if trial_count > max_input_tokens:
            continue
        selected.append(record)
        seen.add(key)
        prompt, count = trial, trial_count
        # A ledger total binds all contributing entries even when the normal top three fit.
        if len(selected) == 3 and not check:
            break
    if check and sum(item["kind"] == "ledger" for item in selected) != check["count"]:
        raise ValueError("流水依据无法全部放入输入预算，请缩小流水范围后重新核对。")
    if ranked_items and not selected:
        raise ValueError("引用记录超过输入预算，请缩小引用范围或选取相关段落。")
    return prompt, selected, count
