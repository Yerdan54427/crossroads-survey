"""Focused checks for the Friday text-to-demand workflow. Uses the local SUMO binary."""
import base64
import gzip
import json
import threading
import unittest
import xml.etree.ElementTree as ET
from collections import Counter
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer

from scenario import SOURCE, parse_command, prepare, rows
from scenario_server import HOST, LocalHandler, sumo_binary


class DemandTest(unittest.TestCase):
    def test_command(self):
        expected = dict(arm="W", label="西进口", start=1800, end=2400, percent=10)
        for s in ("请把西进口的车流量增加百分之十", "西侧车流＋１０％", "我想增加西边的流量10%",
                  "从周五 17:30 开始，接下来十分钟，西进口流量提高10%", "17:30–17:40，西进口增加10%的车流"):
            self.assertEqual(parse_command(s), expected, s)
        self.assertEqual(parse_command("17:59到18:00，南进口-12.5%"),
                         dict(arm="S", label="南进口", start=3540, end=3600, percent=-12.5))
        for s in ("车流增加10%", "南北进口+10%", "西进口左转增加10%", "西进口绿灯增加10%",
                  "西进口车流增加到10%", "西进口不增加10%", "西进口减110%", "17:52西进口+10%",
                  "17:61到18:00东进口+1%", "17:30至17:20东进口+20%", "西进口车流减0%"):
            with self.assertRaises(ValueError, msg=s):
                parse_command(s)
        with self.assertRaisesRegex(ValueError, "取整"):
            prepare("西进口流量增加0.01%")

    def test_real_departures_and_unchanged_agents(self):
        baseline = {q.get("id"): ET.tostring(q) for q in ET.parse(SOURCE / "friday.rou.xml").getroot()}
        roster = {r["agent_id"]: r for r in rows("friday_agents.csv")}
        for s, counts in (("西进口增加10%", (160, 176)), ("北进口减少10%", (76, 68)),
                          ("17:00到17:01，东进口减少100%", (35, 0))):
            p, tree, added, old, new = prepare(s)
            self.assertEqual((len(old), len(new)), counts)
            self.assertEqual((p["before"], p["after"]), counts)
            changed = {q.get("id"): ET.tostring(q) for q in tree.getroot()}
            self.assertEqual(changed.keys()-baseline.keys(), set(added))
            self.assertEqual(baseline.keys()-changed.keys(), old-new)
            for key in baseline.keys() & changed.keys():
                self.assertEqual(changed[key], baseline[key])
            for key in (old-new) | set(added):
                r = added[key] if key in added else roster[key]
                self.assertEqual((r["arm"], r["kind"], r["carry_in"]), (p["arm"], "vehicle", "False"))
                self.assertTrue(p["start"] <= float(r["depart_s"]) < p["end"])
            departures = [float(q.get("depart")) for q in tree.getroot() if q.get("depart")]
            self.assertEqual(departures, sorted(departures))
            if p["arm"] == "W":
                self.assertEqual(Counter(r["turn"] for r in added.values()),
                                 {"through": 12, "right": 2, "left": 1, "uturn": 1})
            if p["arm"] == "N":
                self.assertEqual(p["realized"], -10.53)


class ServiceTest(unittest.TestCase):
    def test_local_simulation(self):
        with ThreadingHTTPServer((HOST, 0), LocalHandler) as server:
            server.host = f"{HOST}:{server.server_port}"
            server.running = threading.Lock()
            server.binary = sumo_binary()
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                self.exercise(server)
            finally:
                server.shutdown()
                worker.join(2)

    def exercise(self, server):
        def post(endpoint="run", origin="http://" + server.host, **body):
            headers = {"Content-Type": "application/json", "Origin": origin, "X-Sumo-Local": "v1"}
            conn = HTTPConnection(HOST, server.server_port, timeout=35)
            try:
                conn.request("POST", "/api/scenario/" + endpoint, json.dumps(body).encode(), headers)
                response = conn.getresponse()
                return response.status, json.loads(response.read())
            finally:
                conn.close()

        command = "17:00 到 17:01，东进口减少20%"
        self.assertEqual(post(origin="https://example.org", text=command)[0], 403)
        self.assertEqual(post(text=command, binary="other")[0], 400)
        self.assertEqual(post("preview", text="延长东进口绿灯10%")[0], 422)
        with server.running:
            self.assertEqual(post(text=command)[0], 409)
        status, preview = post("preview", text=command)
        self.assertEqual(status, 200)
        status, result = post(text=command)
        self.assertEqual(status, 200)
        self.assertEqual(preview, result["plan"])
        self.assertEqual([result[k]["metrics"]["entered"] for k in ("base", "changed")], [35, 28])
        tracks = [json.loads(gzip.decompress(base64.b64decode(result[k]["clips"][0])))
                  for k in ("base", "changed")]
        a, b = tracks
        self.assertNotEqual(a["demand_sha256"], b["demand_sha256"])
        self.assertEqual(a["network_sha256"], b["network_sha256"])
        self.assertEqual(a["frames"][0], b["frames"][0])
        self.assertEqual([f["time"] for f in b["frames"]], [i/2 for i in range(120)])
        self.assertEqual([f["tlsState"] for f in a["frames"]], [f["tlsState"] for f in b["frames"]])
        self.assertNotEqual(a["frames"][-1]["objects"], b["frames"][-1]["objects"])


if __name__ == "__main__":
    unittest.main()
