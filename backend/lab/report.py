"""Join pre-admission traces to committed rows without treating missing events as success."""
import argparse,csv,json,math,statistics
from pathlib import Path
from collections import Counter,defaultdict

def percentile(values,q=.95):
    return sorted(values)[math.ceil(len(values)*q)-1] if values else None
def fraction(n,d):
    return round(100*n/d,3) if d else None

def analyze(root,epsilon=None,deadline=15000,window=120000,target='C',ip_bytes=None):
    rows={}
    for role in 'CL':
        with (root/(role+'.csv')).open(encoding='utf-8-sig') as file:
            group=defaultdict(list)
            for x in csv.DictReader(file):
                group[x['src'],x['eid']].append(x)
            rows[role]=group
    run=root/'run.json'
    events=json.loads(run.read_text()) if run.exists() else []
    scenario=events[0].get('scenario') if events else None
    times={e['action']:e['status']['time'] for e in events}
    start=times.get('cut',0);restore=times.get('restore',10**16)
    finish=restore+window
    control_bytes=0
    generated={};dropped=set();detection={};memory={};traffic=Counter()
    for path in sorted(root.glob('*.log')):
        with path.open(encoding='utf-8',errors='replace') as f:
            for line in f:
                parts=line.split()
                if len(parts)<5 or parts[1]!='VKR' or not parts[0].isdigit():continue
                when=int(parts[0]);op=parts[2];node=parts[3];args=parts[4:]
                if op=='GEN':
                    a=args[0].split('.')
                    if len(a)!=7:raise ValueError('Broken UART record: '+line)
                    if start<=when<restore:
                        key=node,a[0]
                        if key in generated:raise ValueError('Repeated GEN: '+str(key))
                        generated[key]=when,args[0],a[5]
                if op=='DROP':dropped.add((node,args[0]))
                if op=='PATH' and start<=when<restore and int(args[3])>=2:detection.setdefault(node,when-start)
                if op=='Q':
                    prev=memory.get(node,{})
                    memory[node]=dict(min_tx_stack=prev.get('min_tx_stack'),min_heap=int(args[4]),max_nvs_entries=max(prev.get('max_nvs_entries',0),int(args[5])),
                                      min_timer_stack=int(args[7]),storage_error=int(args[8]))
                if start<=when<restore:
                    if op=='TX' and int(args[3])==0:control_bytes+=int(args[4])
                    if op=='PUBLISH':traffic['mqtt_publish']+=1
                    if op=='PUBACK':traffic['mqtt_puback']+=1
                    if op=='STACK':memory.setdefault(node,{})['min_tx_stack']=int(args[0])
                    if op=='TX':traffic['tx_frame_bytes']+=int(args[4])
                    if op=='RX':traffic['rx_receipt_bytes']+=int(args[5])
                    if op=='BLE':traffic['ble_encrypted_payload_bytes']+=int(args[1])
    if not generated and not detection and not control_bytes:raise ValueError('No pre-admission GEN records or PATH transitions in the interval')
    n=Counter();delays=[];archived=[];routes=Counter();payload=0;detail=[]
    for key,(when,raw,kind) in generated.items():
        alert=kind!='SAMPLE'
        role=target if alert else 'C'
        candidates=rows[role][key]
        exact=[x for x in candidates if x['payload']==raw and x['confirmed']]
        n['alerts' if alert else 'samples']+=1
        n['extra_rows']+=max(0,len(candidates)-1)
        n['altered']+=sum(x['payload']!=raw for x in candidates)
        n['drops']+=key in dropped
        n['retries_at_receiver']+=sum(int(x['attempts'])-1 for x in candidates)
        delay=None;outcome='missing'
        if exact:
            row=min(exact,key=lambda x:int(x['confirmed']))
            t=int(row['confirmed'])
            routes[row['route']]+=1
            delay=t-when
            payload+=len(raw);n['delivered']+=1
            if alert:
                delays.append(delay)
                if scenario=='peer' and key[0]=='A' and row['route']!='B':outcome='wrong_route'
                elif epsilon is None or delay < -epsilon:outcome='uncertain'
                elif delay+epsilon<=deadline:outcome='timely'
                elif delay-epsilon>deadline:outcome='late'
                else:outcome='uncertain'
            else:
                archived.append(t)
                outcome='archived' if t<=finish else 'late_archive'
        n[outcome]+=1
        detail.append([*key,kind,role,when,delay,outcome])
    with (root/'events.csv').open('w',newline='',encoding='utf-8') as f:
        writer=csv.writer(f);writer.writerow(['src','eid','kind','target','generated_host_ms','delay_ms','outcome']);writer.writerows(detail)
    result=dict(counts=dict(n),routes=dict(routes),detection_ms=detection,
        alarm_percent_lower=fraction(n['timely'],n['alerts']),
        alarm_percent_upper=fraction(n['timely']+n['uncertain'],n['alerts']),
        archive_percent=fraction(n['archived'],n['samples']),
        archive_finish_ms=max(0,max(archived)-restore) if events and archived and len(archived)==n['samples'] else None,
        p95_alarm_ms=percentile(delays),median_alarm_ms=statistics.median(delays) if delays else None,
        memory=memory,application_bytes=dict(traffic),reference_nodes=sorted({k[0] for k in generated}),
        control_request_bytes=control_bytes,
        ip_bytes_per_second=1000*ip_bytes/(restore-start) if ip_bytes is not None and events and restore>start else None,
        ip_overhead_per_delivered=(ip_bytes-payload)/n['delivered'] if ip_bytes is not None and n['delivered'] else None,
        scenario=scenario,alarm_target=target,epsilon_ms=epsilon,deadline_ms=deadline,
        window_complete=times.get('end',0)>=finish if events else None)
    if scenario in ('outage','repeat') and target!='L':
        result['target_note']='This is the cloud score; repeat with --target L for local registration'
    if events:
        expected={'X%02d'%i for i in range(events[0]['nodes'])} if scenario=='load-outage' else {'A','B'}
        missing=expected-set(result['reference_nodes'])
        if missing:result['scope_warning']='No GEN in interval for '+', '.join(sorted(missing))
    if events and not result['window_complete']:result['warning']='Observation shorter than archive window'
    (root/'report.json').write_text(json.dumps(result,indent=2))
    return result

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('folder',type=Path)
    p.add_argument('--target',choices=['C','L'],default='C')
    p.add_argument('--epsilon',type=float,help='verified bound on observer and clock error, ms')
    p.add_argument('--deadline',type=int,default=15000)
    p.add_argument('--window',type=int,default=120000)
    p.add_argument('--ip-bytes',type=int)
    args=p.parse_args()
    if args.epsilon is not None and args.epsilon<0:p.error('negative epsilon')
    print(json.dumps(analyze(args.folder,args.epsilon,args.deadline,args.window,args.target,args.ip_bytes),indent=2))
