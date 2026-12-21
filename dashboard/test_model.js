const assert=require("node:assert/strict");
const Model=require("./model.js");
const advance=(m,sec)=>{for(let j=0;j<sec;j++)m.tick()};
const balance=m=>assert.equal(m.stats.created,m.stats.cloud+m.stats.retired+m.stats.lost+m.backlog);

const m=new Model();
assert.equal(m.stats.cloud,2);
m.toggle(0,"wifi");advance(m,4);
assert.equal(m.nodes[0].route,"wait");
advance(m,1);
assert.equal(m.nodes[0].route,"B");assert.ok(m.stats.ble>0);
m.toggle(1,"ble");advance(m,10);
assert.equal(m.nodes[0].route,"queue");
const pending=m.nodes[0].q.map(x=>x.id);
assert.ok(pending.length>0);
m.toggle(0,"power");advance(m,20);
assert.deepEqual(m.nodes[0].q.map(x=>x.id),pending);
m.toggle(0,"power");m.toggle(0,"wifi");advance(m,12);balance(m);
assert.equal(m.nodes[0].route,"C");assert.ok(!m.nodes[0].q.some(item=>pending.includes(item.id)));
m.server("cloud");advance(m,22);
assert.ok(m.spool.length>0);assert.equal(m.nodes[0].route,"L");
m.server("local");const stored=m.spool.length;
advance(m,9);assert.equal(m.spool.length,stored);
m.server("cloud");advance(m,15);assert.equal(m.spool.length,stored);
m.server("local");advance(m,15);
assert.ok(m.standby);balance(m);
const full=new Model();
full.server('cloud');full.server('local');
for(let i=0;i<65;i++)full.generate(full.nodes[0],true);
assert.equal(full.stats.lost,1);
advance(full,670);balance(full);assert.equal(full.nodes[0].q.length,192);
full.server('cloud');advance(full,100);balance(full);
assert.ok(full.stats.late>0);
const scale=new Model(64);
advance(scale,10);scale.server("cloud");advance(scale,300);
assert.ok(scale.spool.length>3000);
scale.server("cloud");advance(scale,520);assert.equal(scale.spool.length,0);
for(const count of [2,4,8,16,32,64,2]){
 scale.resize(count);advance(scale,25);assert.equal(scale.nodes.length,count);balance(scale)
}
assert.throws(()=>scale.resize(3));
console.log("OK: failover, BLE, offline, power, replay, overflow, deadlines, conservation, 2–64 nodes");


const fleet=new Model(1024);
advance(fleet,10);
fleet.setGroup(0,128,'wifi',false,true);
advance(fleet,10);
assert.equal(fleet.nodes.filter(n=>n.route==='B').length,64);
assert.ok(fleet.nodes.every(n=>n.route===(n.i<128&&n.guard?'B':'C')));
fleet.setGroup(0,128,'ble',false);
advance(fleet,10);
assert.equal(fleet.nodes.filter(n=>n.route==='queue').length,64);
fleet.setGroup(0,128,'power',false);
advance(fleet,10);
assert.equal(fleet.nodes.filter(n=>n.route==='off').length,128);
fleet.setGroup(0,128,'wifi',true);
fleet.setGroup(0,128,'power',true);
advance(fleet,15);
assert.ok(fleet.nodes.every(n=>n.route==='C'));
balance(fleet);
assert.throws(()=>fleet.resize(1026));
assert.throws(()=>fleet.setRate(0));
const cfg={duration:300,fault:'cloud',rate:8};
let prev=100;
for(const size of Model.TRIAL_SIZES){
 const a=Model.trial(size,cfg),b=Model.trial(size,cfg,true);
 for(const result of [a,b]){
   assert.equal(result.samples,size*60);
   assert.equal(result.alarms,size*30);
   assert.equal(result.generated,result.samples+result.alarms);
   assert.equal(result.lost,0);
   assert.ok(result.archived<=result.samples);
   assert.ok(result.timely<=result.alarms);
   assert.equal(result.trace.at(-1)[3],result.archived);
 }
 assert.equal(a.timely,a.alarms);
 assert.ok(a.peakLocal>0&&a.archivePct<=prev);
 prev=a.archivePct;
 assert.equal(b.ble+b.local+b.peakLocal,0);
 assert.equal(b.archivePct,100);
 assert.ok(b.alarmPct<a.alarmPct);
 if(size===8)assert.equal(a.finish,90);
 if(size===16){assert.equal(a.archived,640);assert.equal(a.finish,null);assert.equal(b.timely,24)}
}
assert.equal(Model.trial(16,{...cfg,rate:128}).archivePct,100);
const wifi=Model.trial(128,{...cfg,fault:'wifi'});
assert.ok(wifi.ble>0);
assert.equal(wifi.alarmPct,100);
assert.equal(wifi.local,0);
const isolated=Model.trial(32,{...cfg,fault:'isolation'});
// Once both servers return, L can accept pending messages until the second successful check.
assert.ok(isolated.trace.filter(([t])=>t<=cfg.duration).every(([, ,spool,cloud])=>spool===0&&cloud===0));
assert.ok(isolated.local>0);
assert.ok(isolated.alarmPct<100);
assert.ok(Model.trial(16,{...cfg,duration:900,fault:'isolation'}).lost>0);
const normal=Model.trial(64,{...cfg,fault:'normal'});
assert.equal(normal.archivePct,100);
assert.equal(normal.alarmPct,100);
assert.equal(normal.ble+normal.local+normal.lost,0);
console.log("OK: 1024 nodes, group isolation, 10 paired trials, BLE, archive throughput, overflow");
