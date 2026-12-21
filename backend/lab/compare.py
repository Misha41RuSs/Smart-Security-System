"""Paired comparisons. Input folders must contain report.json from the same scenario."""
import argparse,json,statistics,csv
from pathlib import Path
from report import percentile

def read(path):
    return json.loads((path/'report.json').read_text())
def pairs(paths):
    data=[read(path) for path in paths]
    if len({(d['scenario'],d['alarm_target'],d['deadline_ms']) for d in data})!=1:
        raise ValueError('Mismatched scenarios, receivers or deadlines')
    if len({(d['counts'].get('alerts'),d['counts'].get('samples')) for d in data})!=1:
        raise ValueError('Unequal generated counts, repeat the pair')
    return data
def successes(path):
    # Ordinal within source and class for identical deterministic input schedules across runs.
    result={};serial={}
    with (path/'events.csv').open() as f:
        for r in csv.DictReader(f):
            if r['kind']=='SAMPLE':continue
            k=r['src'],r['kind']
            serial[k]=serial.get(k,0)+1
            if r['delay_ms'] and r['outcome']!='wrong_route':
                result[k+(serial[k],)]=int(r['delay_ms'])
    return result
def compare_tls(paths):
    pairs(paths)
    times=[successes(path) for path in paths]
    keys=set.intersection(*(set(t) for t in times))
    if not keys:raise ValueError('No common delivered alarms')
    p=[percentile([t[k] for k in keys]) for t in times]
    return dict(matched=len(keys),p95_ms=p,http_delta_ms=p[1]-p[0],mqtt_delta_ms=p[3]-p[2])
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--tls',nargs=4,type=Path,metavar=('HTTP','HTTPS','MQTT','MQTTS'))
    parser.add_argument('--pair',nargs=2,type=Path,action='append',metavar=('CANDIDATE','BASELINE'))
    args=parser.parse_args()
    if args.tls:print(json.dumps(compare_tls(args.tls),indent=2))
    if args.pair:
        diffs=[]
        for paths in args.pair:
            a,b=pairs(paths)
            for node in sorted(set(a['detection_ms']) & set(b['detection_ms'])):
                diffs.append(a['detection_ms'][node]-b['detection_ms'][node])
            print(paths[0],paths[1],[(r['alarm_percent_lower'],r['archive_percent'],r['ip_overhead_per_delivered']) for r in (a,b)])
        print('Matched detection pairs',len(diffs),'median difference ms',statistics.median(diffs) if diffs else None)
if __name__=='__main__':main()
