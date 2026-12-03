from __future__ import annotations

"""Morning forecast (tools/morning_forecast.py), against recorded Weather Service answers: nothing here reaches the
network. Every place and number is invented; the shapes are the API's own (gridpoints/…/forecast, points/…)."""

import io
import json
import os
import tempfile
import unittest
from types import SimpleNamespace

from tools import morning_forecast as mf


def period(start, day, temp, short="Rain Showers", rain=None, words=""):
    return {"startTime": start, "isDaytime": day, "temperature": temp, "shortForecast": short,
            "probabilityOfPrecipitation": {"unitCode": "wmoUnit:percent", "value": rain}, "detailedForecast": words}


HILL = [  # read at 5 AM: today first
    period("2031-03-06T06:00:00-08:00", True, 50, rain=98, words="High near 50, with gusts as high as 22 mph."),
    period("2031-03-06T18:00:00-08:00", False, 43, short="Partly Cloudy", rain=30),
    period("2031-03-07T06:00:00-08:00", True, 48, short="Sunny", rain=20),
]
BAY = [
    period("2031-03-06T06:00:00-08:00", True, 58, rain=98),
    period("2031-03-06T18:00:00-08:00", False, 47, short="Mostly Clear", rain=16),
    period("2031-03-07T06:00:00-08:00", True, 59, short="Sunny", rain=None),
]
PLACES = [{"name": "Hill (3,100 ft)", "square": "XYZ/12,34"}, {"name": "Bay", "square": "MTR/91,108"}]


def answers(by_square, fail=()):
    def get(url):
        for square, items in by_square.items():
            if url.endswith(f"/gridpoints/{square}/forecast"):
                if square in fail:
                    raise OSError("timed out")
                return {"properties": {"periods": items}}
        if "/points/" in url:
            return {"properties": {"gridId": "XYZ", "gridX": 12, "gridY": 34}}
        raise AssertionError(f"unexpected {url}")
    return get


class Line(unittest.TestCase):
    def test_two_places_at_five(self):
        line = mf.compose(PLACES, answers({"XYZ/12,34": HILL, "MTR/91,108": BAY}))
        self.assertEqual(line, "Weather Thu Mar 6. Hill (3,100 ft): rain showers, high 50, 98% rain, gusts 22 mph; "
                               "tonight low 43. Bay: rain showers, high 58, 98% rain; tonight low 47. "
                               "Tomorrow: Hill 48, Bay 59.")

    def test_at_night_it_reads_the_next_day(self):
        night_first = [period("2031-03-05T21:00:00-08:00", False, 44, short="Cloudy")] + HILL
        line = mf.compose(PLACES[:1], answers({"XYZ/12,34": night_first}))
        self.assertTrue(line.startswith("Weather Thu Mar 6. Hill (3,100 ft): rain showers, high 50"), line)

    def test_unknown_rain_is_left_out_and_none_is_dry(self):
        self.assertEqual(mf.rain(period("x", True, 1, rain=None)), "")
        self.assertEqual(mf.rain(period("x", True, 1, rain=0)), ", dry")

    def test_one_place_unavailable(self):
        line = mf.compose(PLACES, answers({"XYZ/12,34": HILL, "MTR/91,108": BAY}, fail={"XYZ/12,34"}))
        self.assertIn("Hill (3,100 ft): unavailable. Bay: rain showers", line)
        self.assertTrue(line.startswith("Weather Thu Mar 6."))

    def test_none_available_still_says_so(self):
        line = mf.compose(PLACES, answers({"XYZ/12,34": HILL, "MTR/91,108": BAY}, fail={"XYZ/12,34", "MTR/91,108"}))
        self.assertEqual(line, "Forecast unavailable")

    def test_at_most_650_characters(self):
        many = [{"name": f"Place {n:02d} with a long name", "square": "XYZ/12,34"} for n in range(12)]
        line = mf.compose(many, answers({"XYZ/12,34": HILL}))
        self.assertEqual(len(line), 650)
        self.assertTrue(line.endswith("…"))


class Places(unittest.TestCase):
    def write(self, value):
        handle = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False)
        json.dump(value, handle)
        handle.close()
        self.addCleanup(os.unlink, handle.name)
        return handle.name

    def test_a_square_never_an_address(self):
        for bad in ("123 Main St, Springfield", "XYZ 12 34", "xyz/12,34", ""):
            with self.subTest(bad=bad), self.assertRaises(mf.Refused):
                mf.read_places(self.write([{"name": "Home", "square": bad}]))

    def test_exactly_a_name_and_a_square(self):
        for bad in ([], {}, [{"name": "Home"}], [{"name": "Home", "square": "MTR/1,2", "address": "x"}],
                    [{"name": "", "square": "MTR/1,2"}]):
            with self.subTest(bad=bad), self.assertRaises(mf.Refused):
                mf.read_places(self.write(bad))
        self.assertEqual(mf.read_places(self.write(PLACES)), PLACES)


class Command(unittest.TestCase):
    def setUp(self):
        handle = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False)
        json.dump(PLACES, handle)
        handle.close()
        self.addCleanup(os.unlink, handle.name)
        self.places = handle.name
        self.get = answers({"XYZ/12,34": HILL, "MTR/91,108": BAY})

    def call(self, argv, code=0):
        calls, out, err = [], io.StringIO(), io.StringIO()

        def run(cmd, **kw):
            calls.append(cmd)
            return SimpleNamespace(returncode=code, stdout="", stderr="no signal")
        return mf.main(argv, get=self.get, run=run, out=out, err=err), calls, out.getvalue(), err.getvalue()

    def test_prints_without_send(self):
        status, calls, out, _ = self.call(["--places", self.places])
        self.assertEqual((status, calls), (0, []))
        self.assertTrue(out.startswith("Weather Thu Mar 6."))

    def test_send_passes_the_line_last(self):
        status, calls, out, _ = self.call(["--places", self.places, "--send", "/bin/notify", "--to", "me"])
        self.assertEqual(status, 0)
        self.assertEqual(calls, [["/bin/notify", "--to", "me", out.strip()]])

    def test_a_failed_send_exits_1(self):
        status, _, _, err = self.call(["--places", self.places, "--send", "/bin/notify"], code=3)
        self.assertEqual(status, 1)
        self.assertIn("Not sent: no signal", err)

    def test_bad_usage_exits_2(self):
        for argv in ([], ["--places"], ["--places", self.places, "--send"], ["--places", self.places, "--mail", "x"]):
            with self.subTest(argv=argv):
                self.assertEqual(self.call(argv)[0], 2)

    def test_square_for_a_point(self):
        status, _, out, _ = self.call(["--square", "40.00,-100.00"])
        self.assertEqual((status, out.strip()), (0, "XYZ/12,34"))
        self.assertEqual(self.call(["--square", "here"])[0], 2)


if __name__ == "__main__":
    unittest.main()
