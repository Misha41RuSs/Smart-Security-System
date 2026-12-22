package com.security.app;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.server.ResponseStatusException;
import static org.junit.jupiter.api.Assertions.*;

@SpringBootTest(properties={"spring.profiles.active=lab","lab.role=C","lab.admin="+LabApiTest.ADMIN,"lab.keys="+LabApiTest.KEYS,
    "spring.datasource.url=jdbc:h2:mem:lab;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1"})
class LabApiTest {
    static final String A="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    static final String ADMIN="cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
    static final String KEYS="A="+A+",B=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb,L="+ADMIN;
    @Autowired LabApi api;
    @Autowired JdbcTemplate db;
    LabWire w=new LabWire("C",KEYS);
    String message(String target,String kind) {
        String body="2|A|"+target+"|D|1|1|1234567890abcdef|"+"a".repeat(32)+".1.100.0.UNKNOWN."+kind+".01"+"00".repeat(17);
        return body+"|"+w.sign("A",body);
    }
    @BeforeEach void reset(){
        db.update("DELETE FROM lab_record");db.update("DELETE FROM lab_conflict");api.fault(ADMIN,"none",0);
    }
    @Test void inspectSpoolWithoutEnvelope() {
        var raw=message("L","TEST");
        var signature=raw.substring(raw.length()-64);
        db.update("INSERT INTO lab_spool VALUES(?,?,?,'WAIT')",signature,raw,123L);
        try {
            var row=LabApi.inspectSpool(db,0).getFirst();
            assertEquals("A",row.source());
            assertEquals("WAIT",row.state());
            assertEquals(raw.split("[|]")[7],row.items().getFirst());
            assertFalse(row.toString().contains(signature));
            assertTrue(LabApi.inspectSpool(db,1).isEmpty());
        } finally {
            db.update("DELETE FROM lab_spool WHERE signature=?",signature);
        }
    }
    @Test void inspectArchive() {
        var raw=message("C","TEST");
        api.receive(raw);
        api.receive(raw);
        var row=api.inspect(ADMIN,0).getFirst();
        assertEquals(2,row.attempts());
        assertEquals("DIRECT",row.state());
        assertEquals(raw.split("[|]")[7],row.items().getFirst());
        assertFalse(row.toString().contains(raw.substring(raw.length()-64)));
        assertTrue(api.inspect(ADMIN,1).isEmpty());
        assertThrows(ResponseStatusException.class,()->api.inspect("bad",0));
        assertThrows(ResponseStatusException.class,()->api.inspect(ADMIN,-1));
    }
    @Test void persistedBeforeLostAck() {
        var raw=message("C","TEST");
        api.fault(ADMIN,"none",1);
        assertThrows(ResponseStatusException.class,()->api.receive(raw));
        var before=api.records(ADMIN,0,0,false).getFirst();
        assertNotNull(before.get("confirmed"));
        String ack=api.receive(raw);
        assertEquals(0,w.checkCloudReceipt("A",raw.substring(raw.length()-64),ack));
        var after=api.records(ADMIN,0,0,false);
        assertEquals(1,after.size());
        assertEquals(2,after.getFirst().get("attempts"));
        assertEquals(before.get("confirmed"),after.getFirst().get("confirmed"));
    }
    @Test void conflictDoesNotOverwrite() {
        api.receive(message("C","TEST"));
        var changed=message("C","LIGHT");
        assertEquals(1,w.checkCloudReceipt("A",changed.substring(changed.length()-64),api.receive(changed)));
        assertEquals("TEST",api.records(ADMIN,0,0,false).getFirst().get("kind"));
        assertEquals(1,api.records(ADMIN,0,0,true).size());
    }
    @Test void isolatedSourceAndOneAuthenticatedHop() {
        var raw=message("C","TEST");
        api.fault(ADMIN,"A",0);
        assertThrows(ResponseStatusException.class,()->api.receive(raw));
        assertThrows(ResponseStatusException.class,()->api.receive(w.wrap("B",raw.replace("TEST","LIGHT"))));
        assertThrows(ResponseStatusException.class,()->api.receive(w.wrap("B",w.wrap("B",raw))));
        api.receive(w.wrap("B",raw));
        assertEquals("B",api.records(ADMIN,0,0,false).getFirst().get("route"));
        var status=api.status(ADMIN);
        assertEquals(1L,status.get("count"));
        var summary=(LabApi.NodeSummary)((java.util.List<?>)status.get("nodes")).getFirst();
        assertEquals("A",summary.source());
        assertEquals(1,summary.confirmed());
        assertNotNull(summary.lastConfirmedMs());
        assertThrows(ResponseStatusException.class,()->api.status("bad"));
    }
    @Test void localReceiptIsNotCloudReceipt() {
        var raw=message("L","TEST");
        assertThrows(ResponseStatusException.class,()->api.receive(raw));
        String ack=api.receive(w.wrap("L",raw));
        assertEquals(0,w.checkCloudReceipt("A",raw.substring(raw.length()-64),ack));
        assertThrows(ResponseStatusException.class,()->w.checkCloudReceipt("A",A,ack));
        assertThrows(ResponseStatusException.class,()->w.checkCloudReceipt("A",A,ack.replace("C|","L|")));
    }
}
