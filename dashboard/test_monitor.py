import unittest
import json
import time
from monitor import Board, EVENTS


class CheckPanel(unittest.TestCase):
    def setUp(self):
        EVENTS.clear()

    def test_real_and_stale(self):
        a=Board("A","COM3")
        a.ingest("[ ЖДУЩ ] Дист: 2.6 см | Свет:    0 | Темп: 28.3 C | Влаж: 31.0 % | Давл: -- гПа")
        a.ingest("IOT STATUS ESP32-SS 179 2 1 SNTP")
        a.ingest("I (123) security_ble: BLE pairing PIN: 012345")
        self.assertNotIn("012345", json.dumps(list(EVENTS)))
        n=a.snapshot(time.monotonic())
        self.assertTrue(n["online"])
        self.assertTrue(n["meta"]["siren"] and n["meta"]["wifi"] and n["meta"]["ble"])
        self.assertEqual(n["meta"]["clock"],"SNTP")
        self.assertEqual(n["values"]["light"],0)
        self.assertIsNone(n["values"]["pressure"])
        self.assertFalse(n["values"]["armed"])
        self.assertFalse(a.snapshot(a.last+4)["online"])
        self.assertFalse(a.snapshot(a.last+4)["values"])

    def test_lab(self):
        b=Board("B","COM4")
        b.ingest("I (123) climate_node: valid T/H/P=1/0/1 T=28.1 C H=0.0 % P=1008.3 hPa")
        b.ingest("VKR Q B 99 0 15 1 66000 40 400 1500 0")
        b.ingest("VKR PATH B 123 34 0 2 1")
        b.ingest("VKR ACK B e1 L 143")
        x=b.snapshot(time.monotonic())
        self.assertEqual(x["values"]["pressure"],1008.3)
        self.assertIsNone(x["values"]["hum"])
        self.assertEqual(x["meta"]["queue"],15)
        self.assertEqual(x["meta"]["route"],"L")
        self.assertEqual(x["meta"]["path"],"Резерв")
        b.ingest("rst:0x1")
        self.assertFalse(b.snapshot(time.monotonic())["online"])

    def test_wrong_role(self):
        a=Board("A","COM3")
        a.ingest("I (1) climate_node: valid T/H/P=1/1/1 T=10.2 C H=45.4 % P=1000.2 hPa")
        self.assertFalse(a.snapshot(time.monotonic())["online"])
        self.assertEqual(a.status,"Проверьте порт")


from unittest.mock import patch
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import threading
import monitor
import bench_control as control

ITEM="a"*32+".1.2000.0.UNKNOWN.TEST.0100ffff0200f6ff2c01fe26"+"00"*6


class FakeChannel:
    def __init__(self,node):
        self.node=node
        self.commands=[]

    def write(self,frame):
        lab,ui,role,tag,op,offset=frame.decode().split()
        assert (lab,ui,role)==("LAB","UI",self.node.role)
        self.commands.append(op)
        self.node.ingest(f"VKR DONE {role} invalid OK")
        assert not self.node.console.pending["event"].is_set()
        if op=="QUEUE":
            self.node.ingest(f"VKR ROW {role} {tag} {ITEM}")
            self.node.ingest(f"VKR PAGE {role} {tag} -1 1")
        self.node.ingest(f"VKR DONE {role} {tag} OK")
        return len(frame)


class LiveControl(unittest.TestCase):
    def setUp(self):
        srv=self.srv=ThreadingHTTPServer(("127.0.0.1",0),monitor.Handler)
        srv.boards=[Board("A","COM3"),Board("B","COM4")]
        srv.control=True
        srv.bench="fixture"
        srv.command_lock=threading.Lock()
        for b in srv.boards:
            b.console.channel=FakeChannel(b)
            b.state("Приём")
            b.last=time.monotonic()
            b.ingest(f"VKR PANEL {b.role} 1 0 1 1 0 0 1 3 0")
        threading.Thread(target=srv.serve_forever,args=(.01,),daemon=True).start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()

    def post(self,role,op,origin=None,offset=0):
        host=f"127.0.0.1:{self.srv.server_port}"
        c=HTTPConnection(host,timeout=4)
        c.request("POST","/api/control",json.dumps(dict(target=role,action=op,offset=offset)),
                  {"X-Stand":"control","Origin":origin or "http://"+host,"Content-Type":"application/json"})
        res=c.getresponse()
        raw=res.read()
        c.close()
        return res.status,json.loads(raw) if res.status!=403 else None

    def test_strict_scope(self):
        self.assertEqual(self.post("A","TEST","https://elsewhere.invalid")[0],403)
        self.assertEqual(self.post("B","TEST")[0],400)
        self.assertEqual(self.post("A","RESTART\nLAB TEST 3")[0],400)
        self.assertEqual(self.post("A","QUEUE",offset=-1)[0],400)
        self.srv.control=False
        self.assertEqual(self.post("A","TEST")[0],403)
        self.assertFalse(self.srv.boards[0].console.channel.commands)

    def test_live_and_stale(self):
        a,b=self.srv.boards
        self.assertEqual(b.snapshot(time.monotonic())["meta"]["queue"],4)
        for op in ("WIFI_OFF","BLE_OFF","WIFI_ON","BLE_ON","RESTORE","RESTART"):
            self.assertEqual(self.post("B",op)[0],200)
        self.assertFalse(a.console.channel.commands)
        row=self.post("A","QUEUE")[1]["rows"][0]
        self.assertIsNone(row["distance"])
        self.assertEqual(row["temp"],-1)
        self.assertEqual(row["humidity"],30)
        self.assertEqual(self.post("A","TEST")[0],200)
        a.console.seen-=10
        self.assertEqual(self.post("A","TEST")[0],409)
        b.ingest("rst:0x1")
        self.assertEqual(self.post("B","RESTART")[0],409)

    @patch("bench_control.endpoint")
    def test_control_server(self,call):
        call.return_value=dict(role="C",mode="none",count=4,backlog=0,standby=False,admin="secret")
        self.assertEqual(self.post("C","LOSE")[0],200)
        call.assert_called_with("fixture","C","fault",{"mode":"none","lost":1})
        self.assertNotIn("admin",self.post("C","ALLOW")[1])
        self.assertEqual(self.post("L","BLOCK_B")[0],400)
        job=dict(source="A",state="WAIT",at=123,attempts=0,items=[ITEM,ITEM])
        call.return_value=[job]*13
        page=self.post("L","QUEUE")[1]
        self.assertEqual(len(page["rows"]),24)
        self.assertEqual(page["next"],12)
        self.assertEqual(page["rows"][1]["batch"],1)


if __name__=="__main__":
    unittest.main()
