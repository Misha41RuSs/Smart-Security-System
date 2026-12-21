package com.security.app;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.util.*;
import static org.springframework.http.HttpStatus.*;
import org.springframework.web.server.ResponseStatusException;

/** Canonical ASCII. Both HTTP and MQTT carry the same authenticated envelope. */
final class LabWire {
    private final Map<String,String> keys = new HashMap<>();
    final String role;
    record Item(String id,String kind,String raw) {}
    record Frame(String src,String route,String op,long boot,long seq,String tag,List<Item> items,String raw) {}

    LabWire(String role,String config) {
        this.role=role;
        require(Set.of("C","L").contains(role));
        for (String part:config.split(",")) {
            String[] kv=part.split("=",2);
            require(kv.length==2 && kv[0].matches("A|B|L|X[0-9]{2}") && kv[1].matches("[a-f0-9]{64}"));
            keys.put(kv[0],kv[1]);
        }
        require(keys.keySet().containsAll(Set.of("A","B","L")));
    }

    private static void require(boolean condition) {
        if(!condition) throw new ResponseStatusException(BAD_REQUEST,"Invalid lab frame");
    }
    static boolean same(String a,String b) {
        return a!=null && b!=null && MessageDigest.isEqual(a.getBytes(StandardCharsets.UTF_8),b.getBytes(StandardCharsets.UTF_8));
    }
    String sign(String src,String text) {
        String key=keys.get(src);
        if(key==null) throw new ResponseStatusException(UNAUTHORIZED);
        try {
            Mac mac=Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key.getBytes(StandardCharsets.US_ASCII),"HmacSHA256"));
            return HexFormat.of().formatHex(mac.doFinal(text.getBytes(StandardCharsets.US_ASCII)));
        } catch(GeneralSecurityException ex) {throw new IllegalStateException(ex);}
    }
    private String checked(String src,String text) {
        int i=text.lastIndexOf('|');
        require(i>0);
        String msg=text.substring(0,i);
        if(!same(sign(src,msg),text.substring(i+1))) throw new ResponseStatusException(UNAUTHORIZED);
        return msg;
    }
    String wrap(String via,String raw) {
        String msg=via+"|"+raw;
        return msg+"|"+sign(via,msg);
    }
    private long number(String s) {
        require(s.matches("[0-9]{1,16}"));
        return Long.parseLong(s);
    }
    Frame parse(String body) {
        require(body.length()<2048 && body.matches("[a-zA-Z0-9|.,]+"));
        String route="DIRECT";
        if(body.startsWith("B|") || body.startsWith("L|")) {
            require(role.equals("C"));
            route=body.substring(0,1);
            body=checked(route,body).substring(2);
        }
        String[] f=body.split("[|]",-1);
        require(f.length==9 && f[0].equals("2") && !f[1].equals("L"));
        checked(f[1],body);
        require(f[2].equals(route.equals("L")?"L":role));
        if(route.equals("B")) require(f[1].equals("A") && !f[3].equals("X"));
        require(f[3].matches("D|P|X") && f[6].matches("[a-f0-9]{16}"));
        if(f[3].equals("X")) require(role.equals("L"));
        require(f[3].equals("D") == !f[7].isEmpty());
        List<Item> items=new ArrayList<>();
        Set<String> ids=new HashSet<>();
        if(!f[7].isEmpty()) for(String line:f[7].split(",",-1)) {
            String[] a=line.split("[.]",-1);
            require(a.length==7 && line.length()<=160 && items.size()<8);
            require(a[0].matches("[a-f0-9]{32}") && ids.add(a[0]));
            number(a[1]); number(a[2]); number(a[3]);
            require(a[4].matches("RTC|SERVER|SNTP|PHONE|UNKNOWN") && (a[4].equals("UNKNOWN")==a[3].equals("0")));
            require(a[5].matches("DISTANCE|LIGHT|OVERHEAT|SAMPLE|TEST") && a[6].matches("01[a-f0-9]{34}"));
            if(f[1].equals("B")) require(a[5].equals("SAMPLE"));
            if(f[1].equals("A") || f[1].equals("B"))
                require(((Integer.parseInt(a[6].substring(2,4),16)&32)!=0)==f[1].equals("B"));
            items.add(new Item(a[0],a[5],line));
        }
        return new Frame(f[1],route,f[3],number(f[4]),number(f[5]),f[8],items,body);
    }
    String receipt(Frame f,int conflicts,long now) {
        String msg=role+"|"+f.tag()+"|"+conflicts+"|"+now;
        return msg+"|"+sign(f.src(),msg);
    }
    int checkCloudReceipt(String src,String tag,String ack) {
        String[] a=checked(src,ack).split("[|]",-1);
        require(a.length==4 && a[0].equals("C") && same(a[1],tag));
        number(a[3]);
        return Math.toIntExact(number(a[2]));
    }
}
