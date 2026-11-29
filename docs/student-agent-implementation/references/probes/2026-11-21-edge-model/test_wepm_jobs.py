import json
from threading import Event, Thread
import time
import unittest

from wepm_jobs import ModelGate, ProfileJobs


def records(count):
    return [{"id": f"receipt-{i}", "text": f"受助后完成第 {i} 次复验。"} for i in range(count)]


def natural(prompt, quota, first_token, cancelled):
    first_token()
    evidence = json.loads(prompt.splitlines()[-1])
    draft = {"items": [{"source": key, "text": value} for key, value in evidence.items()],
             "uncertainty": "独立复验结果仍待观察。"}
    return {"finish_reason": "eos", "text": json.dumps(draft, ensure_ascii=False)}


def wait_until(predicate):
    end = time.monotonic() + 2
    while time.monotonic() < end:
        if predicate():
            return
        time.sleep(0.002)
    raise AssertionError("Timed out waiting for the test worker")


def finished(jobs, key):
    wait_until(lambda: jobs.get(key)["status"] not in {"queued", "running"})
    return jobs.get(key)


class ProfileJobsTest(unittest.TestCase):
    def test_review_reuses_only_intact_batches_within_scope(self):
        rows = records(6)
        scope = {"student_id": "s", "activity_id": "a"}
        calls = []
        def generate(prompt, *args):
            calls.append(prompt)
            return natural(prompt, *args)
        jobs = ProfileJobs(ModelGate(), generate, lambda _: 80)
        def run(material, reviewed=None):
            return finished(jobs, jobs.submit(material, scope=scope, reviewed_job_id=reviewed)["id"])
        base = run(rows)
        self.assertEqual(len(calls), 2)
        with self.assertRaises(ValueError):
            jobs.submit(rows, scope=dict(scope, student_id="different"), reviewed_job_id=base["id"])
        with self.assertRaises(ValueError):
            jobs.submit(rows, scope=dict(scope, activity_id="different"), reviewed_job_id=base["id"])
        same = run(rows, base["id"])
        self.assertEqual(same["observations"], base["observations"])
        self.assertEqual(same["uncertainties"], base["uncertainties"])
        self.assertEqual(same["reused_batches"], 2)
        self.assertIsNone(same["first_token_s"])
        self.assertEqual(len(calls), 2)
        revised = run([dict(rows[1], revision="V2"), *rows[2:]], same["id"])
        self.assertEqual(revised["reused_batches"], 1)
        self.assertEqual(len(calls), 3)
        self.assertNotIn(rows[0]["id"], [item["source"] for item in revised["observations"]])
        version_only = run([dict(rows[1], revision="V3"), *rows[2:]], revised["id"])
        self.assertEqual(version_only["reused_batches"], 1)
        self.assertEqual(len(calls), 4)
        withdrawn = run([], version_only["id"])
        self.assertEqual((withdrawn["observations"], withdrawn["uncertainties"], len(calls)), ([], [], 4))
        fresh = run(rows)
        self.assertEqual((fresh["reused_batches"], len(calls)), (0, 6))

    def test_recent_chat_shortens_only_first_batch_of_fresh_profile(self):
        gate = ModelGate()
        gate.note_interaction()
        jobs = ProfileJobs(gate, natural, lambda _: 80)
        material = records(9)
        self.assertEqual([len(b) for b in jobs._batches([dict(r, signature=r["id"]) for r in material], {})],
                         [1, 2, 3, 3])
        result = finished(jobs, jobs.submit(material)["id"])
        self.assertEqual((result["status"], result["batches_completed"]), ("completed", 4))

    def test_waiting_chat_runs_before_next_profile_batch(self):
        gate = ModelGate()
        entered, release = Event(), Event()
        calls = []

        def generate(prompt, quota, first_token, cancelled):
            self.assertEqual(quota, 384)
            calls.append("profile")
            if len(calls) == 1:
                entered.set()
                self.assertTrue(release.wait(2))
            return natural(prompt, quota, first_token, cancelled)

        def chat():
            with gate.foreground():
                calls.append("chat")

        jobs = ProfileJobs(gate, generate, lambda p: 80, batch_size=1)
        key = jobs.submit(records(3))["id"]
        self.assertTrue(entered.wait(2))
        reader = Thread(target=chat)
        reader.start()
        try:
            wait_until(lambda: bool(gate._foreground))
        finally:
            release.set()
        reader.join(2)
        state = finished(jobs, key)
        self.assertEqual(calls, ["profile", "chat", "profile", "profile"])
        self.assertEqual(state["status"], "completed")
        self.assertEqual([item["source"] for item in state["observations"]],
                         ["receipt-0", "receipt-1", "receipt-2"])
        self.assertLessEqual(state["first_token_s"], state["elapsed_s"])

    def test_split_by_rendered_token_count_and_reject_oversized_singleton(self):
        def count(prompt):
            return 80 + 100 * len(json.loads(prompt.splitlines()[-1]))

        jobs = ProfileJobs(ModelGate(), natural, count, max_input_tokens=200)
        state = finished(jobs, jobs.submit(records(3))["id"])
        self.assertEqual((state["batches_total"], state["batches_completed"]), (3, 3))
        self.assertEqual(len(state["observations"]), 3)
        jobs = ProfileJobs(ModelGate(), natural, count, max_input_tokens=100)
        state = finished(jobs, jobs.submit(records(1))["id"])
        self.assertEqual(state["status"], "failed")
        self.assertIsNone(state["first_token_s"])

    def test_second_batch_failure_publishes_no_partial_profile(self):
        for reason, text in (("length", "{}"), ("repetition", "{}"), ("eos", "invalid"),
                             ("eos", '{"items":[{"source":"E9","text":"编造"}],"uncertainty":"?"}')):
            with self.subTest(reason=reason, text=text):
                def generate(prompt, quota, first_token, cancelled):
                    if "第 0 次" in prompt:
                        return natural(prompt, quota, first_token, cancelled)
                    first_token()
                    return {"finish_reason": reason, "text": text}

                jobs = ProfileJobs(ModelGate(), generate, lambda p: 80, batch_size=1)
                state = finished(jobs, jobs.submit(records(2))["id"])
                self.assertEqual(state["status"], "failed")
                self.assertEqual(state["batches_completed"], 1)
                self.assertEqual(state["observations"], [])
                self.assertEqual(state["uncertainties"], [])

    def test_cancel_reaches_active_generation_and_preserves_terminal_status(self):
        generating, stopped = Event(), Event()

        def generate(prompt, quota, first_token, cancelled):
            generating.set()
            if cancelled.wait(2):
                stopped.set()
            raise RuntimeError("reader exited")

        jobs = ProfileJobs(ModelGate(), generate, lambda p: 80)
        key = jobs.submit(records(1))["id"]
        self.assertTrue(generating.wait(2))
        self.assertEqual(jobs.cancel(key)["status"], "cancelled")
        self.assertTrue(stopped.wait(2))
        self.assertEqual(jobs.get(key)["status"], "cancelled")

    def test_deadline_counts_queue_time_and_releases_waiter(self):
        gate = ModelGate()
        jobs = ProfileJobs(gate, natural, lambda p: 80, first_token_timeout=0.08)
        with gate.foreground():
            state = finished(jobs, jobs.submit(records(1))["id"])
            self.assertEqual(state["status"], "failed")
            self.assertIn("超时", state["error"])
            self.assertIsNone(state["first_token_s"])
        state = finished(jobs, jobs.submit(records(1))["id"])
        self.assertEqual(state["status"], "completed")


if __name__ == "__main__":
    unittest.main()
