import csv,json,tempfile,unittest
from pathlib import Path
from report import analyze

class TestReport(unittest.TestCase):
    def test_deadlines_routes_and_overflow(self):
        with tempfile.TemporaryDirectory() as td:
            p=Path(td)
            (p/'run.json').write_text(json.dumps([dict(action=n,status={'time':t},scenario='peer')
                for n,t in [('cut',1000),('restore',11000),('end',131000)]]))
            (p/'A.log').write_text("""1010 VKR GEN A k1.1.1.0.UNKNOWN.TEST.01
1020 VKR GEN A k2.1.1.0.UNKNOWN.TEST.01
1030 VKR GEN A k3.1.1.0.UNKNOWN.TEST.01
1040 VKR GEN A k4.1.1.0.UNKNOWN.TEST.01
1041 VKR DROP A k4 FULL
1050 VKR GEN A k5.1.1.0.UNKNOWN.SAMPLE.01
1060 VKR GEN A k6.1.1.0.UNKNOWN.SAMPLE.01
7010 VKR PATH A 9999 5 0 2 1
7100 VKR Q A 12000 2 3 1 23232 100 200 2000 0
""")
            header="src,eid,payload,kind,route,seen,confirmed,attempts\n"
            (p/'L.csv').write_text(header)
            (p/'C.csv').write_text(header+"""A,k1,k1.1.1.0.UNKNOWN.TEST.01,TEST,B,1030,1040,2
A,k2,k2.1.1.0.UNKNOWN.TEST.01,TEST,L,1100,1110,1
A,k3,k3.1.1.0.UNKNOWN.TEST.01,TEST,B,16000,16030,1
A,k5,k5.1.1.0.UNKNOWN.SAMPLE.01,SAMPLE,B,11000,13000,1
A,k6,k6.1.1.0.UNKNOWN.SAMPLE.02,SAMPLE,B,13000,14000,1
""")
            r=analyze(p,epsilon=10)
            self.assertEqual((r['alarm_percent_lower'],r['alarm_percent_upper']),(25,50))
            self.assertEqual(r['counts']['wrong_route'],1)
            self.assertEqual(r['counts']['drops'],1)
            self.assertEqual(r['counts']['altered'],1)
            self.assertEqual(r['archive_percent'],50)
            self.assertEqual(r['detection_ms'],{'A':6010})
            self.assertEqual(r['memory']['A']['min_heap'],23232)
            self.assertEqual(r['counts']['retries_at_receiver'],1)
if __name__=='__main__':unittest.main()
