"""Generate per-node build inputs, broker accounts and a private Compose environment."""
import ipaddress, json, os, secrets, shutil
from pathlib import Path

root=Path(__file__).resolve().parents[1]/'.bench'
ip=str(ipaddress.IPv4Address((root/'server.ext').read_text().split('IP:')[1].split(',')[0].strip()))
identity=root/'lab.json'
nodes=['A','B']+['X%02d'%i for i in range(16)]
if not identity.exists():
    data=dict(keys={n:secrets.token_hex(32) for n in nodes+['L']},
              broker={n:secrets.token_hex(24) for n in nodes+['bridge']},
              pair=secrets.token_hex(16),admin=secrets.token_hex(32))
    with identity.open('x') as out:
        json.dump(data,out)
data=json.loads(identity.read_text())
data['host']=ip
tmp=root/'lab.tmp'
tmp.write_text(json.dumps(data))
tmp.replace(identity)
# Out-of-band enrollment. Never put node secrets behind an unauthenticated URL.
profiles=root/'iphone'
profiles.mkdir(mode=0o700,exist_ok=True)
ca=(root/'ca.b64').read_text().strip()
for n in ('A','B'):
    profile=dict(version=1,role=n,host=ip,ca=ca,key=data['keys'][n],pair=data['pair'])
    tmp=profiles/f'ESP32-{n}.tmp'
    with tmp.open('w') as stream:
        os.chmod(tmp,0o600)
        json.dump(profile,stream)
    tmp.replace(profiles/f'ESP32-{n}.json')
    dest=root/n
    dest.mkdir(exist_ok=True)
    shutil.copyfile(root/'ca.pem',dest/'ca.pem')
    fields=dict(HOST=ip,KEY=data['keys'][n],PAIR=data['pair'],BROKER_PASSWORD=data['broker'][n])
    (dest/'lab_config.h').write_text(''.join(f'#define LAB_{k} "{v}"\n' for k,v in fields.items()))
values=dict(BENCH_IP=ip,BENCH_UID=os.getuid() if hasattr(os,'getuid') else 1000,
            DB_PASSWORD=(root/'db-password').read_text().strip(),
            LAB_ADMIN=data['admin'],LAB_KEYS=','.join(f'{k}={v}' for k,v in data['keys'].items()),
            BRIDGE_PASSWORD=data['broker']['bridge'])
(root/'lab.env').write_text(''.join(f'{k}={v}\n' for k,v in values.items()))
(root/'users').write_text(''.join(f'{k}:{v}\n' for k,v in data['broker'].items()))
print('Ready:',ip,'For unified firmware transfer .bench/iphone/ESP32-A.json and ESP32-B.json privately to your phone.')
