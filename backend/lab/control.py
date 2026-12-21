"""Laboratory controller. No credentials in the command line or exported traces."""
import argparse, csv, hashlib, hmac, json, secrets, ssl, threading, time
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from urllib.request import Request, urlopen
from urllib.parse import urlencode

base=Path(__file__).resolve().parents[1]/'.bench'
cfg=json.loads((base/'lab.json').read_text())
ctx=ssl.create_default_context(cafile=str(base/'ca.pem'))
host=cfg['host']
def now():
    return time.time_ns()//1000000

def call(role,action,params=None,data=None):
    url='https://%s:%d/lab/%s'%(host,8443 if role=='C' else 8444,action)
    if params:url+='?'+urlencode(params)
    req=Request(url,data=data,headers={'X-Lab':cfg['admin'],'Content-Type':'text/plain'})
    with urlopen(req,context=ctx,timeout=5) as r:
        return json.load(r)

def fault(role,mode,lost=0):
    return call(role,'fault',dict(mode=mode,lost=lost),b'')

def records(role,since=0,conflicts=False):
    items=[]
    while True:
        page=call(role,'records',dict(since=since,offset=len(items),conflicts=str(conflicts).lower()))
        items.extend(page)
        if len(page)<500:return items

def export(folder,since=0):
    folder.mkdir(parents=True,exist_ok=True)
    for role in 'CL':
        for conflict in (False,True):
            rows=records(role,since,conflict)
            path=folder/(role+('-conflicts' if conflict else '')+'.csv')
            with path.open('w',newline='',encoding='utf-8') as f:
                out=csv.DictWriter(f,fieldnames=['src','eid','payload','kind','route','seen','confirmed','attempts'])
                out.writeheader();out.writerows(rows)

def signed(src,text):
    return text+'|'+hmac.new(cfg['keys'][src].encode(),text.encode(),hashlib.sha256).hexdigest()

def packet(src,target,items,seq,boot,op='D'):
    return signed(src,'|'.join(['2',src,target,op,str(boot),str(seq),secrets.token_hex(8),','.join(items)]))

def validate(src,target,text,reply):
    prefix=target+'|'+text.split('|')[-1]+'|0|'
    return reply.startswith(prefix) and hmac.compare_digest(signed(src,reply.rsplit('|',1)[0]),reply)

def transport(src,protocol):
    if protocol.startswith('mqtt'):
        import paho.mqtt.client as mqtt
        from queue import Queue
        q=Queue()
        ready=threading.Event()
        client=mqtt.Client(mqtt.CallbackAPIVersion.VERSION2,client_id='load-'+src,protocol=mqtt.MQTTv5)
        client.username_pw_set(src,cfg['broker'][src])
        if protocol=='mqtts':client.tls_set_context(ctx)
        client.on_connect=lambda c,u,f,r,p:c.subscribe('vkr/ack/'+src,qos=1)
        client.on_subscribe=lambda *a:ready.set()
        client.on_message=lambda c,u,m:q.put(m.payload.decode())
        props=mqtt.Properties(mqtt.PacketTypes.CONNECT)
        props.SessionExpiryInterval=900
        client.connect(host,8883 if protocol=='mqtts' else 1883,keepalive=15,clean_start=False,properties=props)
        client.loop_start()
        if not ready.wait(8):raise TimeoutError('MQTT subscribe')
        def send(s):
            info=client.publish('vkr/in/'+src,s,qos=1)
            end=time.monotonic()+2
            while time.monotonic()<end:
                ack=q.get(timeout=max(.001,end-time.monotonic()))
                if validate(src,'C',s,ack):return ack
            raise TimeoutError('MQTT application ACK')
        def close():
            client.disconnect();client.loop_stop()
        return send,close
    return lambda text:post('C',text,protocol=='http'),lambda:None

def post(target,text,plain=False):
    scheme='http' if plain else 'https'
    port=(8080 if plain else 8443)+(target=='L')
    req=Request(f'{scheme}://{host}:{port}/lab/frame',data=text.encode(),headers={'Content-Type':'text/plain'})
    with urlopen(req,timeout=2,context=None if plain else ctx) as res:
        return res.read().decode()

def load_test(args,folder):
    gate=threading.Barrier(args.nodes+1,timeout=30)
    stop=threading.Event()
    events=[]
    def mark(action,status):
        events.append(dict(action=action,scenario='load-outage',status=status,observed=now(),
                           nodes=args.nodes,period=args.period,protocol=args.protocol,direct=args.direct))
        (folder/'run.json').write_text(json.dumps(events,indent=2))
    def source(i):
        src='X%02d'%i
        send,close=transport(src,args.protocol)
        gate.wait()
        start=time.monotonic()
        boot=now();seq=0;pending=[];misses=hits=0;backup=False;used=False
        with (folder/(src+'.log')).open('w',buffering=1) as log:
            lock=threading.RLock()
            finished=threading.Event()
            first=threading.Event()
            until=args.warm+args.duration+args.drain
            def emit(*values):
                with lock:print(*values,file=log)
            def confirmed(batch):
                with lock:
                    for item in batch:pending.remove(item)
            def generate():
                generation=0
                while generation<(until if args.outage else args.duration):
                    if finished.wait(max(0,start+generation-time.monotonic())):return
                    t=time.monotonic()-start
                    with lock:
                        stamp=now()
                        kinds=['TEST','SAMPLE'] if args.alarms and i==0 else ['SAMPLE']
                        for kind in kinds:
                            line=f'{secrets.token_hex(16)}.{boot}.{int(t*1000)}.{stamp}.SERVER.{kind}.01'+'00'*17
                            emit(stamp,'VKR GEN',src,line)
                            if sum('.'+kind+'.' in old for old in pending)<(128 if kind=='SAMPLE' else 64):
                                pending.append(line)
                            else:emit(stamp,'VKR DROP',src,line[:32],'FULL')
                        pending.sort(key=lambda item:'.SAMPLE.' in item)
                    first.set()
                    generation+=args.period
            producer=threading.Thread(target=generate)
            producer.start()
            try:
                if not first.wait(5):raise RuntimeError("Missing initial sample")
                probe=0
                while not stop.is_set() and (t:=time.monotonic()-start)<until:
                    if t>=probe:
                        probe+=3
                        with lock:batch=pending[:8]
                        def attempt(target,items,op='D'):
                            nonlocal seq
                            seq+=1
                            msg=packet(src,target,items,seq,boot,op if items or op=='X' else 'P')
                            begin=now()
                            emit(begin,'VKR TX',src,begin,target,seq,len(items),len(msg),msg.split('|')[-1])
                            try:
                                ack=send(msg) if target=='C' else post(target,msg,args.protocol in ('mqtt','http'))
                                ok=validate(src,target,msg,ack)
                            except Exception:
                                ok=False;ack=''
                            emit(now(),'VKR RX',src,now(),target,seq,0 if ok else -1,now()-begin,len(ack))
                            return ok
                        before=time.monotonic()
                        good=attempt('C',[] if backup else batch)
                        if args.outage:
                            elapsed=time.monotonic()-before
                            good=good and elapsed<=2
                            stop.wait(max(0,2-elapsed))
                        if good and not backup:confirmed(batch)
                        hits=hits+1 if good else 0
                        misses=0 if good else misses+1
                        if misses>=2 and not args.direct:backup=True
                        if hits>=2 and backup:
                            backup=False
                            if batch and attempt('C',batch):confirmed(batch)
                        emit(now(),'VKR PATH',src,now(),seq,int(good),misses,int(backup))
                        if backup:
                            used=True
                            if attempt('L',batch):confirmed(batch)
                        elif used and good:used=not attempt('L',[],'X')
                    time.sleep(.02)
            finally:
                finished.set();producer.join();close()
        return len(pending)
    with ThreadPoolExecutor(max_workers=args.nodes) as pool:
        jobs=[pool.submit(source,i) for i in range(args.nodes)]
        try:
            if args.outage:
                for role in 'CL':
                    info=call(role,'status')
                    if info['mode']!='none' or info['drop']:raise RuntimeError('Reset previous fault first')
                mark('start',call('C','status'))
            gate.wait()
            if args.outage:
                time.sleep(args.warm)
                try:
                    mark('cut',fault('C','all'))
                    time.sleep(args.duration)
                finally:mark('restore',fault('C','none'))
                time.sleep(args.drain)
                mark('end',call('L','status'))
            print('Unconfirmed per node',[job.result() for job in jobs])
        finally:
            stop.set()
            gate.abort()

def main():
    parser=argparse.ArgumentParser()
    p=parser.add_subparsers(dest='action',required=True)
    p.add_parser('status')
    a=p.add_parser('fault')
    a.add_argument('role',choices=['C','L'])
    a.add_argument('mode',choices=['none','all','A','B','upload'])
    a.add_argument('--lost',type=int,default=0)
    a=p.add_parser('export');a.add_argument('folder',type=Path);a.add_argument('--since',type=int,default=0)
    a=p.add_parser('load');a.add_argument('folder',type=Path)
    a.add_argument('--nodes',type=int,choices=[2,4,8,16],default=2)
    a.add_argument('--duration',type=int,default=60);a.add_argument('--drain',type=int,default=15)
    a.add_argument('--period',type=float,default=5)
    a.add_argument('--protocol',choices=['https','http','mqtts','mqtt'],default='https')
    a.add_argument('--direct',action='store_true')
    a.add_argument('--outage',action='store_true',help='cut C during duration, restore before drain')
    a.add_argument('--alarms',action='store_true',help='X00 generates test alarms in addition to samples')
    a.add_argument('--warm',type=float,default=0)
    a=p.add_parser('run');a.add_argument('folder',type=Path)
    a.add_argument('scenario',choices=['direct','peer','outage','isolation','lost','repeat'])
    a.add_argument('--uart',nargs=2,metavar=('PORT_A','PORT_B'))
    a.add_argument('--control-only',action='store_true')
    a.add_argument('--fifo',action='store_true')
    a.add_argument('--phase',type=float,default=0)
    a.add_argument('--warm',type=float,default=60)
    a.add_argument('--duration',type=float,default=300)
    a.add_argument('--drain',type=float,default=120)
    args=parser.parse_args()
    if args.action=='run' and min(args.warm,args.phase,args.duration,args.drain)<0:parser.error('Durations must not be negative')
    if args.action=='status':
        for role in 'CL':print(call(role,'status'))
    elif args.action=='fault':print(fault(args.role,args.mode,args.lost))
    elif args.action=='export':export(args.folder,args.since)
    elif args.action=='load':
        if args.period<=0 or args.duration<=0 or min(args.warm,args.drain)<0:parser.error('invalid intervals')
        if args.warm and not args.outage:parser.error('--warm requires --outage')
        args.folder.mkdir(parents=True,exist_ok=False)
        start=now()
        load_test(args,args.folder)
        export(args.folder,start)
    elif args.action=='run':
        args.folder.mkdir(parents=True,exist_ok=False)
        events=[]
        def mark(name,info):
            events.append(dict(scenario=args.scenario,action=name,observed=now(),status=info))
            (args.folder/'run.json').write_text(json.dumps(events,indent=2))
            print(name,info,flush=True)
        for role in 'CL':
            state=call(role,'status')
            if state['mode']!='none' or state['drop']:raise RuntimeError('Reset previous fault first')
        taps=[]
        if args.uart:
            from capture import Capture
            for node,port in zip('AB',args.uart):
                tap=Capture(args.folder,node,port)
                taps.append(tap)
                if not tap.ready.wait(35):raise RuntimeError('No healthy PATH on '+node+' at '+port)
            taps[0].command('FIFO' if args.fifo else 'DEADLINE')
            if args.control_only:
                taps[0].command('SAMPLE 0')
                taps[0].command('TEST 0')
            else:
                taps[0].command('SAMPLE 1')
                taps[0].command('TEST '+str(int((args.warm+args.duration+args.phase+30)/5)+1))
        start=now()
        mark('start',call('C','status'))
        time.sleep(args.warm+args.phase)
        try:
            if args.scenario=='isolation':fault('L','all')
            cut=dict(peer='A',outage='all',isolation='all',repeat='all').get(args.scenario,'none')
            mark('cut',fault('C',cut,int(args.scenario=='lost')))
            time.sleep(args.duration)
            mark('restore',fault('C','none'))
            if args.scenario=='isolation':fault('L','none')
            if args.scenario=='repeat':
                time.sleep(.6);mark('second_cut',fault('C','all'))
                time.sleep(15);mark('restore',fault('C','none'))
            time.sleep(args.drain)
            mark('end',call('L','status'))
        finally:
            try:fault('C','none')
            finally:
                if args.scenario=='isolation':fault('L','none')
                if args.control_only and taps:taps[0].command('SAMPLE 1')
                for tap in taps:tap.close()
        export(args.folder,start)
if __name__=='__main__':main()
