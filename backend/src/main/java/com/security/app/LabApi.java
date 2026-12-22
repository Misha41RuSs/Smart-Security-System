package com.security.app;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.*;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import javax.net.ssl.*;
import java.net.URI;
import java.net.http.*;
import java.nio.file.*;
import java.security.KeyStore;
import java.security.cert.CertificateFactory;
import java.time.Duration;
import java.util.*;
import static org.springframework.http.HttpStatus.*;

@RestController
@Profile("lab")
@EnableScheduling
@RequestMapping("/lab")
public class LabApi {
    private final LabWire wire;
    private final JdbcTemplate db;
    private final TransactionTemplate tx;
    private final String admin;
    private final URI cloud;
    private final HttpClient client;
    private final boolean local;
    private volatile String cut="none";
    private int drop;
    // Scan persisted jobs once after startup. When idle there is no background SQL or uplink traffic.
    private volatile boolean awake=true;
    private static final org.slf4j.Logger log=org.slf4j.LoggerFactory.getLogger(LabApi.class);

    public LabApi(JdbcTemplate db,TransactionTemplate tx,
                  @Value("${lab.role}") String role,@Value("${lab.keys}") String keys,
                  @Value("${lab.admin}") String admin,@Value("${lab.cloud:}") String url,
                  @Value("${lab.ca:}") String ca) throws Exception {
        this.db=db; this.tx=tx; this.wire=new LabWire(role,keys); this.admin=admin;
        if(!admin.matches("[a-f0-9]{64}")) throw new IllegalArgumentException("Invalid lab administrator key");
        local=role.equals("L");
        cloud=URI.create(url);
        if(local && !"https".equals(cloud.getScheme())) throw new IllegalArgumentException("Expected HTTPS upstream");
        HttpClient.Builder builder=HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2));
        if(local) {
            var store=KeyStore.getInstance(KeyStore.getDefaultType());
            store.load(null,null);
            try(var in=Files.newInputStream(Path.of(ca))) {
                store.setCertificateEntry("bench",CertificateFactory.getInstance("X.509").generateCertificate(in));
            }
            var trust=TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
            trust.init(store);
            var context=SSLContext.getInstance("TLS");
            context.init(null,trust.getTrustManagers(),null);
            builder.sslContext(context);
        }
        client=builder.build();
    }
    private void authorize(String token) {
        if(!LabWire.same(admin,token)) throw new ResponseStatusException(UNAUTHORIZED);
    }

    // One writer per receiver. Serializing here also orders the post-commit observations.
    @PostMapping(value="/frame",produces="text/plain")
    public synchronized String receive(@RequestBody String data) {
        var f=wire.parse(data);
        if(cut.equals("all") || (cut.equals(f.src()) && f.route().equals("DIRECT")) ||
                (cut.equals("B") && f.route().equals("B")) || cut.equals("upload") && f.route().equals("L"))
            throw new ResponseStatusException(SERVICE_UNAVAILABLE);
        long now=System.currentTimeMillis();
        int flags=Objects.requireNonNull(tx.execute(status -> store(f,now)));
        long confirmed=System.currentTimeMillis();
        if(local) {
            if(!awake && !f.op().equals("X")) log.info("ACTIVATE L {}",confirmed);
            awake=true;
        }
        // This timestamp is an upper bound observed after commit. Never replace a known first commit.
        for(var e:f.items()) {
            db.update("UPDATE lab_record SET confirmed=? WHERE src=? AND eid=? AND confirmed IS NULL AND payload=?",
                    confirmed,f.src(),e.id(),e.raw());
        }
        if(!f.items().isEmpty()) {
            log.info("COMMIT {} {} {} {} {} mask={}",wire.role,confirmed,f.src(),f.route(),f.tag(),flags);
            if(drop>0) {drop--; throw new ResponseStatusException(SERVICE_UNAVAILABLE);}
        }
        return wire.receipt(f,flags,confirmed);
    }

    private int store(LabWire.Frame f,long now) {
        if(local) {
            var sessions=db.queryForList("SELECT boot,seq FROM lab_session WHERE src=?",f.src());
            boolean active=!f.op().equals("X");
            if(sessions.isEmpty())
                db.update("INSERT INTO lab_session VALUES(?,?,?,?)",f.src(),f.boot(),f.seq(),active);
            else db.update("UPDATE lab_session SET boot=?,seq=?,active=? WHERE src=? AND (boot<? OR (boot=? AND seq<?))",
                    f.boot(),f.seq(),active,f.src(),f.boot(),f.boot(),f.seq());
        }
        int mask=0,index=0; boolean fresh=false;
        for(var e:f.items()) {
            var old=db.queryForList("SELECT payload FROM lab_record WHERE src=? AND eid=?",String.class,f.src(),e.id());
            if(old.isEmpty()) {
                db.update("INSERT INTO lab_record(src,eid,payload,kind,route,seen) VALUES(?,?,?,?,?,?)",
                        f.src(),e.id(),e.raw(),e.kind(),f.route(),now);
                fresh=true;
            } else if(old.getFirst().equals(e.raw())) {
                db.update("UPDATE lab_record SET attempts=attempts+1 WHERE src=? AND eid=?",f.src(),e.id());
            } else {
                mask|=1<<index;
                if(db.queryForObject("SELECT count(*) FROM lab_conflict WHERE src=? AND eid=? AND payload=?",
                        Integer.class,f.src(),e.id(),e.raw())==0)
                    db.update("INSERT INTO lab_conflict VALUES(?,?,?,?)",f.src(),e.id(),e.raw(),now);
            }
            index++;
        }
        if(local && fresh) {
            // Only spool a fully consistent batch. Split mixed batches so rejected copies cannot migrate.
            if(mask==0) enqueue(f.tag(),f.raw(),now);
            else for(int i=0;i<f.items().size();i++) if((mask&(1<<i))==0) {
                String[] fields=f.raw().split("[|]",-1);
                fields[7]=f.items().get(i).raw();
                String raw=String.join("|",Arrays.copyOf(fields,8));
                String tag=wire.sign(f.src(),raw);
                enqueue(tag,raw+"|"+tag,now);
            }
        }
        return mask;
    }
    private void enqueue(String tag,String raw,long now) {
        db.update("INSERT INTO lab_spool VALUES(?,?,?,'WAIT')",tag,raw,now);
    }
    @Scheduled(fixedDelay=500)
    public void forward() {
        if(!local || !awake || cut.equals("all") || cut.equals("upload")) return;
        for(var job:db.queryForList("SELECT signature,envelope FROM lab_spool WHERE state='WAIT' ORDER BY enqueued LIMIT 8")) {
            try {
                String raw=(String)job.get("envelope"),tag=(String)job.get("signature");
                var req=HttpRequest.newBuilder(cloud).timeout(Duration.ofSeconds(3))
                        .header("Content-Type","text/plain").POST(HttpRequest.BodyPublishers.ofString(wire.wrap("L",raw))).build();
                var res=client.send(req,HttpResponse.BodyHandlers.ofString());
                if(res.statusCode()!=200) return;
                int flags=wire.checkCloudReceipt(raw.split("[|]",3)[1],tag,res.body());
                if(flags==0) db.update("DELETE FROM lab_spool WHERE signature=?",tag);
                else db.update("UPDATE lab_spool SET state='CONFLICT' WHERE signature=?",tag);
            } catch(InterruptedException ex) {Thread.currentThread().interrupt();return;}
              catch(Exception ex) { log.debug("Upload deferred: {}",ex.getClass().getSimpleName());return; }
        }
        synchronized(this) {
            if(db.queryForObject("SELECT count(*) FROM lab_spool",Integer.class)==0 &&
               db.queryForObject("SELECT count(*) FROM lab_session WHERE active=true",Integer.class)==0) {
                awake=false;
                log.info("STANDBY L {}",System.currentTimeMillis());
            }
        }
    }

    @PostMapping("/fault")
    public synchronized Map<String,Object> fault(@RequestHeader("X-Lab") String token,
             @RequestParam String mode,@RequestParam(defaultValue="0") int lost) {
        authorize(token);
        if(!Set.of("none","A","B","all","upload").contains(mode) || lost<0 || lost>100)
            throw new ResponseStatusException(BAD_REQUEST);
        cut=mode; drop=lost;
        return status(token);
    }
    @GetMapping("/status")
    public synchronized Map<String,Object> status(@RequestHeader("X-Lab") String token) {
        authorize(token);
        int backlog=db.queryForObject("SELECT count(*) FROM lab_spool",Integer.class);
        var open=db.queryForList("SELECT src FROM lab_session WHERE active=true",String.class);
        // Group by original source. A relayed by B still counts towards A.
        var nodes=db.query("SELECT src, COUNT(*), COUNT(confirmed), MAX(confirmed) " +
                        "FROM lab_record GROUP BY src ORDER BY src",
                (rs,i)->new NodeSummary(rs.getString(1),rs.getLong(2),rs.getLong(3),
                        rs.getObject(4,Long.class)));
        return Map.of("role",wire.role,"mode",cut,"time",System.currentTimeMillis(),"drop",drop,
                "sessions",open,"backlog",backlog,"standby",local && backlog==0 && open.isEmpty(),
                "conflicts",db.queryForObject("SELECT count(*) FROM lab_conflict",Integer.class),
                "count",nodes.stream().mapToLong(NodeSummary::records).sum(),"nodes",nodes);
    }
    public record NodeSummary(String source,long records,long confirmed,Long lastConfirmedMs) {}
    // L pages contain batches, C pages contain records. Do not expose
    // signatures or replayable envelopes to the operator.
    public record Inspection(String source,String state,long at,int attempts,List<String> items) {}
    @GetMapping("/inspect")
    public List<Inspection> inspect(@RequestHeader("X-Lab") String token,
            @RequestParam(defaultValue="0") int offset) {
        authorize(token);
        if(offset<0) throw new ResponseStatusException(BAD_REQUEST);
        if(local) return inspectSpool(db,offset);
        return db.query("SELECT src,route,seen,attempts,payload FROM lab_record " +
                "ORDER BY seen DESC,src,eid LIMIT 13 OFFSET ?", (rs,i)->
                new Inspection(rs.getString(1),rs.getString(2),rs.getLong(3),rs.getInt(4),
                        List.of(rs.getString(5))),offset);
    }

    static List<Inspection> inspectSpool(JdbcTemplate db,int offset) {
        return db.query("SELECT envelope,state,enqueued FROM lab_spool " +
                "ORDER BY enqueued,signature LIMIT 13 OFFSET ?", (rs,i)-> {
            var fields=rs.getString(1).split("[|]",-1);
            return new Inspection(fields[1],rs.getString(2),rs.getLong(3),0,
                    List.of(fields[7].split(",")));
        },offset);
    }

    @GetMapping("/records")
    public List<Map<String,Object>> records(@RequestHeader("X-Lab") String token,
        @RequestParam(defaultValue="0") long since,@RequestParam(defaultValue="0") int offset,
        @RequestParam(defaultValue="false") boolean conflicts) {
        authorize(token);
        if(offset<0) throw new ResponseStatusException(BAD_REQUEST);
        String table=conflicts?"lab_conflict":"lab_record";
        return db.queryForList("SELECT * FROM "+table+" WHERE seen>=? ORDER BY seen,src,eid,payload LIMIT 500 OFFSET ?",since,offset);
    }
}
