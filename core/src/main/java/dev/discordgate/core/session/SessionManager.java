package dev.discordgate.core.session;

import dev.discordgate.core.crypto.HmacSigner;
import dev.discordgate.core.model.JoinResult;
import dev.discordgate.core.model.LoginDeniedEvent;
import dev.discordgate.core.model.ServerSettingsEvent;
import dev.discordgate.core.model.SessionStatus;
import dev.discordgate.core.model.SignedApprovalEvent;
import dev.discordgate.core.net.BackendClient;
import java.io.IOException;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.BiConsumer;
import java.util.function.Consumer;

/**
 * Loader-independent session coordinator handling fail-closed admission,
 * impersonation blocking, signed approval verification, replay protection, and denial disconnects.
 */
public final class SessionManager {
    public static final class BackendUnavailableException extends RuntimeException {
        public BackendUnavailableException(String message, Throwable cause) {
            super(message, cause);
        }
    }

    public static final class LoginRejectedException extends RuntimeException {
        public LoginRejectedException(String message) {
            super(message);
        }
    }

    private final BackendClient backendClient;
    private final String hmacSecret;
    private final Consumer<PlayerSession> onUnfreeze;
    private final BiConsumer<PlayerSession, String> onDenyDisconnect;
    private final Consumer<String> logger;
    private final ConcurrentHashMap<UUID, PlayerSession> byPlayerUuid = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, PlayerSession> byUsernameLower = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<UUID, PlayerSession> byConnectionSessionId = new ConcurrentHashMap<>();
    private final Set<String> usedApprovalNonces = ConcurrentHashMap.newKeySet();
    private final AtomicBoolean returnEffectsEnabled = new AtomicBoolean(true);
    private final AtomicBoolean reconciling = new AtomicBoolean(false);
    private volatile boolean holdQuarantineUntilPortalExit = false;

    public SessionManager(
            BackendClient backendClient,
            String hmacSecret,
            Consumer<PlayerSession> onUnfreeze,
            BiConsumer<PlayerSession, String> onDenyDisconnect,
            Consumer<String> logger
    ) {
        this.backendClient = backendClient;
        this.hmacSecret = hmacSecret;
        this.onUnfreeze = onUnfreeze;
        this.onDenyDisconnect = onDenyDisconnect;
        this.logger = logger;
    }

    /**
     * Prevents kick-by-impersonation: if a username (case-insensitive) is already online
     * and authenticated (or actively pending), reject any new connection claiming that name.
     */
    public Optional<String> checkLoginRejectionReason(String username) {
        if (username == null || username.isBlank()) {
            return Optional.of("Invalid username.");
        }
        PlayerSession existing = byUsernameLower.get(username.toLowerCase());
        if (existing != null) {
            if (existing.isAuthenticated()) {
                return Optional.of("That username is already online and authenticated.");
            }
            return Optional.of("A login session for that username is already in progress.");
        }
        return Optional.empty();
    }

    /**
     * Registers the incoming connection with the backend.
     * Fails closed if the backend is unreachable or if a RESUMED signature fails verification.
     */
    public PlayerSession prepareJoin(UUID playerUuid, String username, String playerIp) {
        UUID connectionSessionId = UUID.randomUUID();
        JoinResult result;
        try {
            result = backendClient.notifyJoin(connectionSessionId, username, playerUuid, playerIp);
        } catch (IOException | InterruptedException e) {
            if (e instanceof InterruptedException) {
                Thread.currentThread().interrupt();
            }
            throw new BackendUnavailableException("DiscordGate backend is unreachable.", e);
        }

        if (result.status() == JoinResult.Status.REJECTED) {
            String reason = switch (String.valueOf(result.rejectionReason())) {
                case "account_locked" -> "This DiscordGate account is locked.";
                case "pending_request_exists" -> "A pending login approval already exists for this username.";
                case "invalid_offline_uuid" -> "Offline UUID mismatch for username.";
                default -> "Login rejected by DiscordGate.";
            };
            throw new LoginRejectedException(reason);
        }

        PlayerSession.State state;
        if (result.status() == JoinResult.Status.RESUMED) {
            if (!verifyAndConsumeApproval(
                    result.serverId(),
                    connectionSessionId.toString(),
                    username,
                    playerUuid.toString(),
                    result.approvedAt(),
                    result.approvalNonce(),
                    result.approvalSignature())) {
                throw new LoginRejectedException("Invalid session resume signature.");
            }
            state = PlayerSession.State.AUTHENTICATED;
        } else if (result.status() == JoinResult.Status.PENDING_APPROVAL) {
            state = PlayerSession.State.FROZEN_PENDING_APPROVAL;
        } else {
            state = PlayerSession.State.FROZEN_UNREGISTERED;
        }

        PlayerSession session = new PlayerSession(
                connectionSessionId,
                result.serverId(),
                playerUuid,
                username,
                state,
                result.code(),
                result.matchCode(),
                result.verifyUrl(),
                result.expiresAt()
        );

        byPlayerUuid.put(playerUuid, session);
        byUsernameLower.put(session.usernameLower(), session);
        byConnectionSessionId.put(connectionSessionId, session);
        return session;
    }

    public void setHoldQuarantineUntilPortalExit(boolean hold) {
        this.holdQuarantineUntilPortalExit = hold;
    }

    public boolean isReturnEffectsEnabled() {
        return returnEffectsEnabled.get();
    }

    public void onServerSettings(ServerSettingsEvent event) {
        if (event != null) {
            returnEffectsEnabled.set(event.returnEffectsEnabled());
        }
    }

    public Optional<PlayerSession> getSession(UUID playerUuid) {
        return Optional.ofNullable(byPlayerUuid.get(playerUuid));
    }

    public boolean isFrozen(UUID playerUuid) {
        PlayerSession session = byPlayerUuid.get(playerUuid);
        return session != null && session.isFrozen();
    }

    public boolean isQuarantined(UUID playerUuid) {
        PlayerSession session = byPlayerUuid.get(playerUuid);
        return session != null && session.isQuarantined();
    }

    public boolean isAuthenticated(UUID playerUuid) {
        PlayerSession session = byPlayerUuid.get(playerUuid);
        return session != null && session.isAuthenticated();
    }

    public List<String> onlineAuthenticatedUsernames() {
        return byPlayerUuid.values().stream()
                .filter(PlayerSession::isAuthenticated)
                .map(PlayerSession::username)
                .sorted(String.CASE_INSENSITIVE_ORDER)
                .toList();
    }

    public void sendHeartbeat() {
        try {
            backendClient.sendHeartbeatAndReadReturnEffects(onlineAuthenticatedUsernames())
                    .ifPresent(returnEffectsEnabled::set);
        } catch (Exception e) {
            logger.accept("DiscordGate heartbeat failed: " + e.getMessage());
        }
    }

    /**
     * Unfreezes a frozen session ONLY if the approval event carries a valid per-server HMAC signature
     * bound to this exact active connectionSessionId, username, and offline UUID, with an unused nonce.
     */
    public boolean onSignedApproval(SignedApprovalEvent event) {
        UUID sessionId;
        try {
            sessionId = UUID.fromString(event.connectionSessionId());
        } catch (IllegalArgumentException e) {
            return false;
        }
        PlayerSession session = byConnectionSessionId.get(sessionId);
        if (session == null || !session.isFrozen()) {
            return false;
        }

        if (!session.username().equalsIgnoreCase(event.username())
                || !session.playerUuid().toString().equalsIgnoreCase(event.offlineUuid())) {
            logger.accept("Rejected approval event with mismatched identity for session " + sessionId);
            return false;
        }

        if (!verifyAndConsumeApproval(
                session.serverId(),
                event.connectionSessionId(),
                session.username(),
                session.playerUuid().toString(),
                event.approvedAt(),
                event.approvalNonce(),
                event.approvalSignature())) {
            logger.accept("Rejected approval event with invalid or replayed signature for session " + sessionId);
            return false;
        }

        if (holdQuarantineUntilPortalExit) {
            session.markAwaitingPortalEntry();
        } else {
            session.markAuthenticated();
        }
        onUnfreeze.accept(session);
        return true;
    }

    public void onLoginDenied(LoginDeniedEvent event) {
        UUID sessionId;
        try {
            sessionId = UUID.fromString(event.connectionSessionId());
        } catch (IllegalArgumentException e) {
            return;
        }
        PlayerSession session = byConnectionSessionId.get(sessionId);
        if (session == null || !session.isFrozen()) {
            return;
        }
        // Keep session in byPlayerUuid (isQuarantined == true) until disconnect save() finishes!
        session.markDeniedDisconnecting();
        byUsernameLower.remove(session.usernameLower(), session);
        byConnectionSessionId.remove(session.connectionSessionId(), session);
        String msg = switch (String.valueOf(event.reason())) {
            case "expired" -> "DiscordGate login approval expired. Please rejoin.";
            case "too_many_attempts" -> "Too many incorrect match code attempts. Login denied.";
            case "locked" -> "This DiscordGate account is locked.";
            default -> "DiscordGate login request was denied.";
        };
        onDenyDisconnect.accept(session, msg);
    }

    public void reconcilePendingSessions() {
        if (!reconciling.compareAndSet(false, true)) {
            return;
        }
        try {
            List<PlayerSession> frozen = byConnectionSessionId.values().stream()
                    .filter(PlayerSession::isFrozen)
                    .toList();

            for (PlayerSession session : frozen) {
                try {
                    SessionStatus status = backendClient.checkSessionStatus(session.connectionSessionId());
                    if (status.status() == SessionStatus.State.APPROVED && session.isFrozen()) {
                        onSignedApproval(new SignedApprovalEvent(
                                session.connectionSessionId().toString(),
                                status.username(),
                                status.offlineUuid(),
                                status.approvedAt(),
                                status.approvalNonce(),
                                status.approvalSignature()
                        ));
                    } else if ((status.status() == SessionStatus.State.DENIED
                            || status.status() == SessionStatus.State.EXPIRED) && session.isFrozen()) {
                        onLoginDenied(new LoginDeniedEvent(
                                session.connectionSessionId().toString(),
                                session.username(),
                                status.status() == SessionStatus.State.EXPIRED ? "expired" : "denied"
                        ));
                    }
                } catch (Exception e) {
                    logger.accept("Failed to reconcile session " + session.connectionSessionId() + ": " + e.getMessage());
                }
            }
        } finally {
            reconciling.set(false);
        }
    }

    /**
     * Fail-closed watchdog: disconnects expired frozen sessions locally even if the backend
     * is unreachable and never delivered a login_denied event.
     */
    public int enforceLocalExpirations(long graceMillis) {
        return enforceLocalExpirations(System.currentTimeMillis(), graceMillis);
    }

    public int enforceLocalExpirations(long nowMillis, long graceMillis) {
        List<PlayerSession> expired = byConnectionSessionId.values().stream()
                .filter(s -> s.isLocallyExpired(nowMillis, graceMillis))
                .toList();
        int count = 0;
        for (PlayerSession session : expired) {
            if (!session.isFrozen()) {
                continue;
            }
            // Keep session in byPlayerUuid (isQuarantined == true) until disconnect save() finishes!
            session.markDeniedDisconnecting();
            byUsernameLower.remove(session.usernameLower(), session);
            byConnectionSessionId.remove(session.connectionSessionId(), session);
            onDenyDisconnect.accept(session, "DiscordGate login approval expired. Please rejoin.");
            count++;
        }
        return count;
    }

    public void onDisconnect(UUID playerUuid) {
        PlayerSession removed = byPlayerUuid.get(playerUuid);
        if (removed == null) {
            return;
        }
        removeSession(removed);

        if (removed.isFrozen()) {
            Thread.ofVirtual().name("discordgate-disconnect").start(() -> {
                try {
                    backendClient.notifyDisconnect(removed.connectionSessionId(), removed.username());
                } catch (Exception e) {
                    logger.accept("Failed to notify disconnect for " + removed.username() + ": " + e.getMessage());
                }
            });
        }
    }

    private void removeSession(PlayerSession session) {
        byPlayerUuid.remove(session.playerUuid(), session);
        byUsernameLower.remove(session.usernameLower(), session);
        byConnectionSessionId.remove(session.connectionSessionId(), session);
    }

    private boolean verifyAndConsumeApproval(
            String serverId,
            String connectionSessionId,
            String username,
            String offlineUuid,
            String approvedAt,
            String approvalNonce,
            String approvalSignature
    ) {
        if (approvalNonce == null || approvalNonce.isBlank()) {
            return false;
        }
        boolean validSig = HmacSigner.verifyApprovalSignature(
                hmacSecret,
                serverId,
                connectionSessionId,
                username.toLowerCase(),
                offlineUuid,
                approvedAt,
                approvalNonce,
                approvalSignature
        );
        if (!validSig) {
            return false;
        }
        return usedApprovalNonces.add(approvalNonce);
    }
}
