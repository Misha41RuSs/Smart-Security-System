"""Only transport adapters. Neither adapter can sign an application receipt."""
import http.server, os, ssl, sys, threading, urllib.request
from concurrent.futures import ThreadPoolExecutor

tls=ssl.create_default_context(cafile=os.getenv('LAB_CA','/run/ca.pem'))
def forward(service,body):
    endpoint=os.getenv('LAB_'+service.upper()+'_ENDPOINT','https://'+service+':8443')
    req=urllib.request.Request(endpoint+'/lab/frame',data=body,headers={'Content-Type':'text/plain'})
    with urllib.request.urlopen(req,timeout=2,context=tls) as response:
        return response.read(180)

class Plain(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        if self.path!='/lab/frame' or self.headers.get('Content-Type')!='text/plain':
            return self.send_error(404)
        n=int(self.headers.get('Content-Length',0))
        if not 0<n<2048:
            return self.send_error(413)
        try:
            ack=forward('cloud' if self.server.server_port==8080 else 'local',self.rfile.read(n))
        except OSError:
            return self.send_error(503)
        self.send_response(200)
        self.send_header('Content-Length',str(len(ack)))
        self.end_headers()
        self.wfile.write(ack)

if sys.argv[1:]==['plain']:
    address=os.getenv('LAB_BIND','')
    threading.Thread(target=http.server.ThreadingHTTPServer((address,8080),Plain).serve_forever,daemon=True).start()
    http.server.ThreadingHTTPServer((address,8081),Plain).serve_forever()
else:
    import paho.mqtt.client as mqtt
    def connected(c,userdata,flags,reason,properties):
        if not reason.is_failure:c.subscribe('vkr/in/+',qos=1)
    pool=ThreadPoolExecutor(max_workers=8)
    def incoming(c,userdata,msg):
        pool.submit(deliver,c,msg)
    def deliver(c,msg):
        peer=msg.topic.split('/')[-1]
        if not (msg.payload.startswith(('2|'+peer+'|C|').encode()) or
                peer=='B' and msg.payload.startswith(b'B|2|A|C|')):
            return
        try:
            ack=forward('cloud',msg.payload)
        except OSError:
            return
        c.publish('vkr/ack/'+peer,ack,qos=1)
    c=mqtt.Client(mqtt.CallbackAPIVersion.VERSION2,client_id='vkr-adapter',protocol=mqtt.MQTTv5)
    c.username_pw_set('bridge',os.environ['BRIDGE_PASSWORD'])
    c.tls_set_context(tls)
    c.on_connect=connected
    c.on_message=incoming
    c.connect(os.getenv('LAB_BROKER','broker'),8883,keepalive=15)
    c.loop_forever()
