"""Regression checks for local source selection and whole-prompt admission."""
import unittest

import numpy as np
from wepm_evidence import assemble_evidence, exact_lookup, rank_candidates, select_candidates


def receipt(identifier, *, student=None, activity="activity-1", version="V2", scope="练习组",
            stage="executed", observed="0000/1"):
    source = identifier.replace("I-", "R-")
    batch = identifier.split("-")[-1]
    title = f"{scope} · 四位 ALU 进位 · 作业批次 {batch} {version}"
    meta = {"activity_id": activity, "source_id": source, "revision": version,
            "scope": scope, "stage": stage}
    if student:
        meta["student_id"] = student
    return {"id": identifier, "kind": "photo" if identifier.startswith("I-") else "note",
            "title": title, "meta": meta, "vector": [1.0],
            "text": f"输入 [1] · 实测输出 {observed} · 回执编号 {source}。输出格式为 F/Cout。"}


class EvidenceTests(unittest.TestCase):
    def test_vector_ranking_preserves_scope_rounding_ties_and_fallback(self):
        matrix = np.array([[1.0, 0], [.900039, 0], [.900045, 0], [.2, 0]] + [[0, 1]] * 12)
        items = [{"_row": row} for row in [2, 1, 3]]
        for candidates in (items, [*items, {"_row": 7}]):
            ranked = rank_candidates(candidates, matrix, [1, 0], 6)
            self.assertEqual([(r["_row"], r["score"]) for r in ranked], [(2, .9), (1, .9)])
        self.assertEqual(rank_candidates(items[2:], matrix, [1, 0], 6), [{"_row": 3, "score": .2}])
        self.assertEqual(rank_candidates([], matrix, [1, 0], 6), [])

    def test_context_constrains_same_id_before_ranking(self):
        a = receipt("R-K43-B02", student="a")
        b = receipt("R-K43-B02", student="b")
        old = receipt("R-K43-B02", student="a", version="V1")
        other = receipt("R-K43-B02", student="a", activity="other")
        missing_owner = receipt("R-K43-B02")
        question = "回执 R-K43-B02 的实测输出是什么？"
        items = [b, old, other, missing_owner, a]
        selected = select_candidates(question, items, context={
            "student_id": "a", "activity_id": "activity-1", "scope": "练习组", "revision": "V2"})
        self.assertEqual(selected, [a])
        self.assertEqual(select_candidates(question, [a, b]), [])
        self.assertNotIn("vector", exact_lookup(question, selected)[1][0])
        with self.assertRaises(ValueError):
            select_candidates(question, items, context={"studnt_id": "a"})

    def test_scope_and_ids_cannot_fall_back_to_nearby_rows(self):
        ready = receipt("R-K43-B02")
        example = receipt("R-K39-B02", scope="示例组")
        items = [ready, example]
        for question in ("R-K39-B02 练习组的实测值", "练习组 B07 的实测值",
                         "「网络测量」作业批次 B02 的练习组 V2 实测值",
                         "对照回执 R-K43-B02 和 R-K43-B09", "比较练习组 V2 和 V4 回执"):
            with self.subTest(question=question):
                self.assertEqual(select_candidates(question, items), [])
        self.assertEqual(select_candidates("回执 R-K43-B02", [ready], context={"revision": "V1"}), [])
        self.assertEqual(exact_lookup("哪里有记录", [])[1], [])

    def test_completed_measurement_preserves_photo_or_text_source(self):
        docs = [receipt("I-K43-B02"), receipt("R-K43-B02")]
        question = "四位 ALU 进位作业批次 B02 的练习组 V2 实测输出？"
        text, evidence = exact_lookup(question, select_candidates(question, docs))
        self.assertIn("F=0000，Cout=1", text)
        self.assertEqual(evidence[0]["id"], "R-K43-B02")
        photos = select_candidates(question + "请引用回执图", docs)
        self.assertEqual(exact_lookup(question, photos)[1][0]["id"], "I-K43-B02")
        pending = receipt("R-K61-B02", version="V3", stage="compiled_only")
        answer, evidence = exact_lookup("V3 有实测值吗？", [pending])
        self.assertIn("尚未执行", answer)
        self.assertNotIn("0000", answer)
        self.assertIsNone(exact_lookup("为什么出现这个实测值？", docs))
        self.assertEqual(exact_lookup(question, [docs[1], receipt("R-K43-B03")])[1], [])

    def test_budget_is_applied_to_final_template_without_cutting_evidence(self):
        small = receipt("R-K43-B02")
        large = dict(receipt("R-K43-B03"), text="大" * 600)
        # A mock processor with a nonzero template overhead catches character-only admission.
        count_tokens = lambda p: len(p.encode("utf-8")) + 19
        args = {"count_tokens": count_tokens}
        _, _, exact_size = assemble_evidence("请解释", [small], **args)
        prompt, selected, count = assemble_evidence("请解释", [large, small, small],
                                                    max_input_tokens=exact_size, **args)
        self.assertEqual([item["id"] for item in selected], [small["id"]])
        self.assertIn("V2", prompt)
        self.assertIn("R-K43-B02", prompt)
        self.assertEqual(count, count_tokens(prompt))
        with self.assertRaises(ValueError):
            assemble_evidence("请解释", [small], max_input_tokens=exact_size - 1, **args)
        with self.assertRaises(ValueError):
            assemble_evidence("不可截掉的学生原话", [], max_input_tokens=5, **args)

    def test_fitting_prompt_counts_once_and_hides_index_rows(self):
        items = [dict(receipt(f"R-K43-B0{i}"), _row=i) for i in range(1, 5)]
        measured = []
        def count(text):
            measured.append(text)
            return len(text) + 8
        prompt, selected, size = assemble_evidence("解释", items, count_tokens=count)
        self.assertEqual(measured, [prompt])
        self.assertEqual(size, len(prompt) + 8)
        self.assertEqual([row["id"] for row in selected], [row["id"] for row in items[:3]])
        self.assertTrue(all("_row" not in row for row in selected))


if __name__ == "__main__":
    unittest.main()
