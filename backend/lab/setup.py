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
for n in ('A','B'):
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
print('Ready:',ip,'Transfer ONLY .bench/A and .bench/B privately to firmware/build/lab/.')
