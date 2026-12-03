package dev.discordgate.core.session;

import java.time.Instant;
import java.util.UUID;

/**
 * Tracks a single player's connection session and freeze/authentication state.
 */
public final class PlayerSession {
    public enum State {
        FROZEN_UNREGISTERED,
        FROZEN_PENDING_APPROVAL,
        DENIED_DISCONNECTING,
        AUTHENTICATED
    }

    private final UUID connectionSessionId;
    private final String serverId;
    private final UUID playerUuid;
    private final String username;
    private final String usernameLower;
    private volatile State state;
    private volatile boolean awaitingPortalEntry = false;
    private final String registrationCode;
    private final String matchCode;
    private final String verifyUrl;
    private final String expiresAt;
    private final long createdAtMs;
    private final long expiresAtMs;

    private volatile double anchorX;
    private volatile double anchorY;
    private volatile double anchorZ;
    private volatile float anchorYaw;
    private volatile float anchorPitch;
    private volatile boolean anchorInitialized;

    public PlayerSession(
            UUID connectionSessionId,
            String serverId,
            UUID playerUuid,
            String username,
            State state,
            String registrationCode,
            String matchCode,
            String verifyUrl,
            String expiresAt
    ) {
        this.connectionSessionId = connectionSessionId;
        this.serverId = serverId;
        this.playerUuid = playerUuid;
        this.username = username;
        this.usernameLower = username.toLowerCase();
        this.state = state;
        this.registrationCode = registrationCode;
        this.matchCode = matchCode;
        this.verifyUrl = verifyUrl;
        this.expiresAt = expiresAt;
        this.createdAtMs = System.currentTimeMillis();
        long parsedExp;
        try {
            parsedExp = (expiresAt != null && !expiresAt.isBlank())
                    ? Instant.parse(expiresAt).toEpochMilli()
                    : this.createdAtMs + 90_000L;
        } catch (Exception ignored) {
            parsedExp = this.createdAtMs + 90_000L;
        }
        this.expiresAtMs = parsedExp;
    }

    public UUID connectionSessionId() {
        return connectionSessionId;
    }

    public String serverId() {
        return serverId;
    }

    public UUID playerUuid() {
        return playerUuid;
    }

    public String username() {
        return username;
    }

    public String usernameLower() {
        return usernameLower;
    }

    public State state() {
        return state;
    }

    public boolean isFrozen() {
        return state == State.FROZEN_UNREGISTERED || state == State.FROZEN_PENDING_APPROVAL;
    }

    public boolean isPendingApproval() {
        return state == State.FROZEN_PENDING_APPROVAL;
    }

    public boolean isAuthenticated() {
        return state == State.AUTHENTICATED;
    }

    public boolean isAwaitingPortalEntry() {
        return awaitingPortalEntry;
    }

    public void setAwaitingPortalEntry(boolean awaitingPortalEntry) {
        this.awaitingPortalEntry = awaitingPortalEntry;
    }

    public boolean isQuarantined() {
        return isFrozen() || awaitingPortalEntry || state == State.DENIED_DISCONNECTING;
    }

    public void markDeniedDisconnecting() {
        this.awaitingPortalEntry = false;
        this.state = State.DENIED_DISCONNECTING;
    }

    public void markAuthenticated() {
        this.state = State.AUTHENTICATED;
    }

    public void markAwaitingPortalEntry() {
        this.awaitingPortalEntry = true;
        this.state = State.AUTHENTICATED;
    }

    public String registrationCode() {
        return registrationCode;
    }

    public String matchCode() {
        return matchCode;
    }

    public String verifyUrl() {
        return verifyUrl;
    }

    public String expiresAt() {
        return expiresAt;
    }

    public long expiresAtMs() {
        return expiresAtMs;
    }

    public boolean isLocallyExpired(long nowMillis, long graceMillis) {
        return isFrozen() && expiresAtMs > createdAtMs && nowMillis >= expiresAtMs + Math.max(0L, graceMillis);
    }

    public long remainingSeconds() {
        long remMs = expiresAtMs - System.currentTimeMillis();
        return Math.max(0L, (remMs + 999L) / 1000L);
    }

    public float remainingFraction() {
        long total = Math.max(1_000L, expiresAtMs - createdAtMs);
        long rem = Math.max(0L, expiresAtMs - System.currentTimeMillis());
        return Math.max(0.0f, Math.min(1.0f, (float) rem / (float) total));
    }

    public void setAnchor(double x, double y, double z, float yaw, float pitch) {
        this.anchorX = x;
        this.anchorY = y;
        this.anchorZ = z;
        this.anchorYaw = yaw;
        this.anchorPitch = pitch;
        this.anchorInitialized = true;
    }

    public boolean hasAnchor() {
        return anchorInitialized;
    }

    public double anchorX() {
        return anchorX;
    }

    public double anchorY() {
        return anchorY;
    }

    public double anchorZ() {
        return anchorZ;
    }

    public float anchorYaw() {
        return anchorYaw;
    }

    public float anchorPitch() {
        return anchorPitch;
    }
}
