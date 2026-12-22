"""Exercise the actual production profile generator without using the operator's .bench."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


class ProfileTest(unittest.TestCase):
    def test_scoped_credentials_and_address_change(self):
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work)
            script = folder/'lab'/'setup.py'
            script.parent.mkdir()
            shutil.copyfile(Path(__file__).with_name('setup.py'), script)
            base = folder/'.bench'
            base.mkdir()
            (base/'ca.b64').write_text('DER')
            (base/'ca.pem').write_text('PEM')
            (base/'db-password').write_text('database-only')

            def create(ip):
                (base/'server.ext').write_text('subjectAltName=IP:'+ip+',DNS:cloud')
                subprocess.run([sys.executable, str(script)], check=True, stdout=subprocess.PIPE)
                return [json.loads((base/'iphone'/f'ESP32-{r}.json').read_text()) for r in 'AB']

            a,b = create('192.168.1.2')
            private = json.loads((base/'lab.json').read_text())
            self.assertNotEqual(a['key'],b['key'])
            for role, item in zip('AB',[a,b]):
                self.assertEqual(item, dict(version=1, role=role, host='192.168.1.2',
                    key=private['keys'][role], pair=private['pair'], ca='DER'))
            self.assertEqual(create('10.0.0.4'),[dict(p,host='10.0.0.4') for p in (a,b)])


if __name__ == '__main__':
    unittest.main()
