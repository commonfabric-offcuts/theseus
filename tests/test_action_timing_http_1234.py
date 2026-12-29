from __future__ import annotations

import json
import re
import threading
from concurrent.futures import ThreadPoolExecutor
from unittest import mock
import test_http


class ActionTimingHTTP(test_http.HTTPContractTests):
    def test_only_the_successful_opening_runner_sends_cache_flags(self):
        from aim_next.topic_open_timing import begin_cache_pass

        payload = {"name": "topic_opening", "args": {"topic_id": "private-topic"}}
        answer = {"instance_id": "new-test", "items": []}

        def view(actor, name, args):
            first = begin_cache_pass()
            first.front = "miss"
            first.lookup_exchange("hit")
            first.lookup_exchange("miss")
            begin_cache_pass().front = "hit"
            return answer

        with mock.patch.object(self.store, "view", view):
            status, headers, raw = self.request("/api/view", payload)
            self.assertEqual((status, json.loads(raw)), (200, answer))
            self.assertEqual(headers["X-AIM-Opening-Cache"], "miss/mixed hit/bypass")
            self.assertIn("aim_store", headers["Server-Timing"])
            answer["error"] = {"code": "FORBIDDEN"}
            self.assertNotIn("X-AIM-Opening-Cache", self.request("/api/view", payload)[1])
            del answer["error"]
        with mock.patch.object(self.server.shared_reads, "read", return_value=answer):
            self.assertNotIn("X-AIM-Opening-Cache", self.request("/api/view", payload)[1])
        self.assertNotIn("X-AIM-Opening-Cache", self.request("/api/view", dict(payload, name="topic"))[1])

    def test_request_reports_only_bounded_server_spans_and_static_assets_do_not_inherit_them(self):
        status, headers, _body = self.request('/api/view?__aim_timing=request-one', {"name": "topic", "args": {}})
        self.assertEqual(status, 200)
        header = headers.get('Server-Timing')
        self.assertIsNotNone(header)
        self.assertRegex(header, r'^aim_admission;dur=[0-9.]+, aim_store;dur=[0-9.]+$')
        for duration in re.findall(r'dur=([0-9.]+)', header):
            self.assertGreaterEqual(float(duration), 0)
            self.assertLessEqual(float(duration), 3600000)
        status, headers, _body = self.request('/app.js', method='GET', authenticated=False)
        self.assertEqual(status, 200)
        self.assertNotIn('Server-Timing', headers)
        self.assertTrue(any(call[0] == 'view' and call[2] == 'topic' for call in self.store.calls))


    def timing_upload(self, operation, **args):
        return self.request("/api/command", self.command(
            kind="performance.record", operation_id=operation, target={}, args={"records": [], **args}))

    def test_timing_upload_uses_its_own_lane_when_interactive_and_read_through_are_full(self):
        with self.server.command_slots, self.server.command_slots, self.server.read_through_slots:
            status, _, raw = self.timing_upload("timing-isolated")
        self.assertEqual(status, 200, raw)
        self.assertTrue(json.loads(raw)["recorded"])
        self.assertEqual([call[2]["operation_id"] for call in self.store.calls], ["timing-isolated"])

    def test_second_timing_upload_waits_and_read_through_can_run(self):
        with ThreadPoolExecutor(max_workers=2) as executor:
            first = executor.submit(self.timing_upload, "timing-first", hold=True)
            try:
                self.assertTrue(self.store.command_started.wait(1))
                lane = self.server.timing_upload_slots
                acquire = lane.acquire
                waiting = threading.Event()

                def wait_for_slot(*args, **kwargs):
                    waiting.set()
                    return acquire(*args, **kwargs)

                with mock.patch.object(lane, "acquire", side_effect=wait_for_slot):
                    second = executor.submit(self.timing_upload, "timing-second")
                    self.assertTrue(waiting.wait(1), "the second upload reached its waiting lane")
                    self.assertFalse(second.done())
                    self.assertEqual([call[2]["operation_id"] for call in self.store.calls], ["timing-first"])
                    through = self.command(kind="topic.read_through", operation_id="through", args={"seq": 4})
                    self.assertEqual(self.request("/api/command", through)[0], 200)
                    self.assertEqual(self.request("/api/command", self.command())[0], 200)
                    self.assertFalse(first.done())
                    self.assertFalse(second.done())
                    self.store.release_command.set()
                    self.assertEqual(second.result(timeout=3)[0], 200)
            finally:
                self.store.release_command.set()
            self.assertEqual(first.result(timeout=3)[0], 200)
        self.assertEqual([call[2]["operation_id"] for call in self.store.calls],
                         ["timing-first", "through", "send-A", "timing-second"])

    def test_timing_upload_refuses_after_lane_wait_or_request_deadline_before_opening_store(self):
        lane = self.server.timing_upload_slots
        for request_timeout in (10.0, 0.25):
            with self.subTest(request_timeout=request_timeout):
                self.server.request_timeout = request_timeout
                with lane, mock.patch.object(lane, "acquire", wraps=lane.acquire) as acquire, \
                        mock.patch.object(self.server, "store_factory", wraps=self.server.store_factory) as store_factory:
                    status, _, raw = self.timing_upload("timing-refused")
                self.assertEqual(status, 503, raw)
                result = json.loads(raw)
                self.assertFalse(result["recorded"])
                self.assertEqual(result["error"]["code"], "SERVER_BUSY")
                self.assertTrue(result["error"]["retryable"])
                acquire.assert_called_once()
                wait = acquire.call_args.kwargs["timeout"]
                self.assertGreater(wait, 0)
                self.assertLessEqual(wait, min(2.0, request_timeout))
                store_factory.assert_not_called()
        self.assertEqual(self.store.calls, [])


for _name in dir(test_http.HTTPContractTests):
    if _name.startswith('test_'):
        setattr(ActionTimingHTTP, _name, None)
