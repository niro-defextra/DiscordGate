package dev.discordgate.core.crypto;

import java.nio.charset.StandardCharsets;
import java.security.InvalidKeyException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.HexFormat;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Produces and verifies canonical HMAC-SHA256 signatures matching the DiscordGate web backend.
 */
public final class HmacSigner {
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final HexFormat HEX = HexFormat.of();

    private HmacSigner() {}

    public static String sha256Hex(byte[] data) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            return HEX.formatHex(md.digest(data));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    public static String buildCanonicalString(
            String method,
            String pathAndQuery,
            String timestampSeconds,
            String nonce,
            byte[] body
    ) {
        String bodyHash = sha256Hex(body == null ? new byte[0] : body);
        return String.join("\n",
                method.toUpperCase(),
                pathAndQuery,
                timestampSeconds,
                nonce,
                bodyHash);
    }

    public static String sign(
            String hmacSecret,
            String method,
            String pathAndQuery,
            String timestampSeconds,
            String nonce,
            byte[] body
    ) {
        return hmacSha256Hex(hmacSecret, buildCanonicalString(method, pathAndQuery, timestampSeconds, nonce, body));
    }

    public static String buildApprovalCanonicalString(
            String serverId,
            String connectionSessionId,
            String usernameLower,
            String offlineUuid,
            String approvedAt,
            String approvalNonce
    ) {
        return String.join("\n",
                "APPROVE",
                serverId,
                connectionSessionId,
                usernameLower,
                offlineUuid.toLowerCase(),
                approvedAt,
                approvalNonce);
    }

    public static String signApproval(
            String hmacSecret,
            String serverId,
            String connectionSessionId,
            String usernameLower,
            String offlineUuid,
            String approvedAt,
            String approvalNonce
    ) {
        String canonical = buildApprovalCanonicalString(
                serverId, connectionSessionId, usernameLower, offlineUuid, approvedAt, approvalNonce);
        return hmacSha256Hex(hmacSecret, canonical);
    }

    public static boolean verifyApprovalSignature(
            String hmacSecret,
            String serverId,
            String connectionSessionId,
            String usernameLower,
            String offlineUuid,
            String approvedAt,
            String approvalNonce,
            String signatureHex
    ) {
        if (hmacSecret == null || serverId == null || connectionSessionId == null
                || usernameLower == null || offlineUuid == null || approvedAt == null
                || approvalNonce == null || signatureHex == null || signatureHex.length() != 64) {
            return false;
        }
        String expected = signApproval(
                hmacSecret, serverId, connectionSessionId, usernameLower, offlineUuid, approvedAt, approvalNonce);
        return MessageDigest.isEqual(
                expected.getBytes(StandardCharsets.UTF_8),
                signatureHex.toLowerCase().getBytes(StandardCharsets.UTF_8));
    }

    private static String hmacSha256Hex(String secret, String message) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return HEX.formatHex(mac.doFinal(message.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException | InvalidKeyException e) {
            throw new IllegalStateException("Failed to sign HMAC-SHA256 payload", e);
        }
    }

    public static String generateNonce() {
        byte[] bytes = new byte[16];
        RANDOM.nextBytes(bytes);
        return HEX.formatHex(bytes);
    }
}
