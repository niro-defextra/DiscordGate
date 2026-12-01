package dev.discordgate.core.session;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.discordgate.core.crypto.HmacSigner;
import dev.discordgate.core.model.JoinResult;
import dev.discordgate.core.model.LoginDeniedEvent;
import dev.discordgate.core.model.SessionStatus;
import dev.discordgate.core.model.SignedApprovalEvent;
import dev.discordgate.core.net.BackendClient;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class SessionManagerTest {
    private static final String SECRET = "c".repeat(64);

    @Test
    void failsClosedWhenBackendUnreachableWhileAuthenticatedSessionContinues() {
        BackendClient client = new BackendClient() {
            private boolean firstDone = false;

            @Override
            public JoinResult notifyJoin(UUID connectionSessionId, String username, UUID offlineUuid, String playerIp)
                    throws IOException {
                if ("Alice".equals(username) && !firstDone) {
                    firstDone = true;
                    String approvedAt = "2026-12-01T00:00:00Z";
                    String nonce = "0123456789abcdef0123456789abcdef";
                    String sig = HmacSigner.signApproval(
                            SECRET, "srv-1", connectionSessionId.toString(), "alice", offlineUuid.toString(), approvedAt, nonce);
                    return new JoinResult(
                            JoinResult.Status.RESUMED,
                            "srv-1",
                            "Alice",
                            offlineUuid.toString(),
                            null,
                            null,
                            null,
                            null,
                            null,
                            approvedAt,
                            nonce,
                            sig,
                            null);
                }
                throw new IOException("Connection refused");
            }

            @Override
            public void notifyDisconnect(UUID connectionSessionId, String username) {}

            @Override
            public SessionStatus checkSessionStatus(UUID connectionSessionId) {
                return new SessionStatus(SessionStatus.State.PENDING, null, null, null, null, null);
            }
        };

        SessionManager manager = new SessionManager(client, SECRET, s -> {}, (s, r) -> {}, msg -> {});
        UUID aliceId = UUID.randomUUID();
        PlayerSession aliceSession = manager.prepareJoin(aliceId, "Alice", "127.0.0.1");
        assertTrue(aliceSession.isAuthenticated());

        UUID bobId = UUID.randomUUID();
        assertThrows(SessionManager.BackendUnavailableException.class,
                () -> manager.prepareJoin(bobId, "Bob", "127.0.0.2"));

        assertTrue(manager.isAuthenticated(aliceId));
        assertFalse(manager.isFrozen(aliceId));
    }

    @Test
    void requiresValidSignedApprovalForCurrentSessionAndRejectsReplaysOrWrongSession() {
        List<PlayerSession> unfrozen = new ArrayList<>();
        List<String> deniedReasons = new ArrayList<>();

        BackendClient client = new BackendClient() {
            @Override
            public JoinResult notifyJoin(UUID connectionSessionId, String username, UUID offlineUuid, String playerIp) {
                return new JoinResult(
                        JoinResult.Status.PENDING_APPROVAL,
                        "srv-1",
                        username,
                        offlineUuid.toString(),
                        null,
                        "482915",
                        UUID.randomUUID().toString(),
                        "2026-12-01T00:01:30Z",
                        "https://gate.example.com/verify",
                        null,
                        null,
                        null,
                        null);
            }

            @Override
            public void notifyDisconnect(UUID connectionSessionId, String username) {}

            @Override
            public SessionStatus checkSessionStatus(UUID connectionSessionId) {
                return new SessionStatus(SessionStatus.State.PENDING, null, null, null, null, null);
            }
        };

        SessionManager manager = new SessionManager(client, SECRET, unfrozen::add, (s, r) -> deniedReasons.add(r), msg -> {});
        UUID steveId = UUID.randomUUID();
        PlayerSession session = manager.prepareJoin(steveId, "Steve", "127.0.0.1");
        assertTrue(session.isFrozen());
        assertTrue(session.isPendingApproval());
        assertEquals("482915", session.matchCode());

        // Case-insensitive duplicate kick attempt is blocked
        assertTrue(manager.checkLoginRejectionReason("sTeVe").isPresent());

        String approvedAt = "2026-12-01T00:00:30Z";
        String nonce = "abcdef0123456789abcdef0123456789";

        // Forged / wrong signature must NOT unfreeze
        assertFalse(manager.onSignedApproval(new SignedApprovalEvent(
                session.connectionSessionId().toString(),
                "Steve",
                steveId.toString(),
                approvedAt,
                nonce,
                "0".repeat(64))));
        assertTrue(session.isFrozen());

        // Approval signed for a different session ID must NOT unfreeze this session
        UUID wrongSessionId = UUID.randomUUID();
        String wrongSessionSig = HmacSigner.signApproval(
                SECRET, "srv-1", wrongSessionId.toString(), "steve", steveId.toString(), approvedAt, nonce);
        assertFalse(manager.onSignedApproval(new SignedApprovalEvent(
                session.connectionSessionId().toString(),
                "Steve",
                steveId.toString(),
                approvedAt,
                nonce,
                wrongSessionSig)));
        assertTrue(session.isFrozen());

        // Valid approval signed for THIS exact connectionSessionId unfreezes Steve
        String validSig = HmacSigner.signApproval(
                SECRET, "srv-1", session.connectionSessionId().toString(), "steve", steveId.toString(), approvedAt, nonce);
        assertTrue(manager.onSignedApproval(new SignedApprovalEvent(
                session.connectionSessionId().toString(),
                "Steve",
                steveId.toString(),
                approvedAt,
                nonce,
                validSig)));
        assertFalse(manager.isFrozen(steveId));
        assertTrue(manager.isAuthenticated(steveId));
        assertEquals(1, unfrozen.size());

        // Replaying the exact same approval nonce on a new session fails
        manager.onDisconnect(steveId);
        PlayerSession session2 = manager.prepareJoin(steveId, "Steve", "127.0.0.1");
        String replaySig = HmacSigner.signApproval(
                SECRET, "srv-1", session2.connectionSessionId().toString(), "steve", steveId.toString(), approvedAt, nonce);
        assertFalse(manager.onSignedApproval(new SignedApprovalEvent(
                session2.connectionSessionId().toString(),
                "Steve",
                steveId.toString(),
                approvedAt,
                nonce,
                replaySig)));
        assertTrue(session2.isFrozen());

        // Denial event disconnects frozen session cleanly
        manager.onLoginDenied(new LoginDeniedEvent(session2.connectionSessionId().toString(), "Steve", "denied"));
        assertFalse(manager.isFrozen(steveId));
        assertEquals(1, deniedReasons.size());
    }
}
