package dev.discordgate.core.crypto;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;

class HmacSignerTest {
    @Test
    void signsCanonicalRequestDeterministically() {
        String secret = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        byte[] body = "{\"username\":\"Steve\"}".getBytes(StandardCharsets.UTF_8);

        String sig1 = HmacSigner.sign(secret, "post", "/api/v1/mod/session/join", "1750000000", "nonce1234567890123456", body);
        String sig2 = HmacSigner.sign(secret, "POST", "/api/v1/mod/session/join", "1750000000", "nonce1234567890123456", body);

        assertEquals(64, sig1.length());
        assertEquals(sig1, sig2);

        String differentSig = HmacSigner.sign(
                secret,
                "POST",
                "/api/v1/mod/session/join",
                "1750000001",
                "nonce1234567890123456",
                body);
        assertNotEquals(sig1, differentSig);
    }

    @Test
    void signsAndVerifiesApprovalEventSignature() {
        String secret = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        String sig = HmacSigner.signApproval(
                secret,
                "srv-1",
                "11111111-1111-1111-1111-111111111111",
                "steve",
                "22222222-2222-2222-2222-222222222222",
                "2026-12-01T12:00:00Z",
                "0123456789abcdef0123456789abcdef");

        assertTrue(HmacSigner.verifyApprovalSignature(
                secret,
                "srv-1",
                "11111111-1111-1111-1111-111111111111",
                "steve",
                "22222222-2222-2222-2222-222222222222",
                "2026-12-01T12:00:00Z",
                "0123456789abcdef0123456789abcdef",
                sig));

        // Wrong session must fail verification
        assertFalse(HmacSigner.verifyApprovalSignature(
                secret,
                "srv-1",
                "99999999-9999-9999-9999-999999999999",
                "steve",
                "22222222-2222-2222-2222-222222222222",
                "2026-12-01T12:00:00Z",
                "0123456789abcdef0123456789abcdef",
                sig));
    }

    @Test
    void generates128BitHexNonces() {
        String n1 = HmacSigner.generateNonce();
        String n2 = HmacSigner.generateNonce();
        assertEquals(32, n1.length());
        assertNotEquals(n1, n2);
    }
}
