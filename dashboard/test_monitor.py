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


if __name__=="__main__":
    unittest.main()
