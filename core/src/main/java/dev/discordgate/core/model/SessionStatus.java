package dev.discordgate.core.model;

/**
 * Polled fallback status for an active pending connection session.
 */
public record SessionStatus(
        State status,
        String username,
        String offlineUuid,
        String approvedAt,
        String approvalNonce,
        String approvalSignature
) {
    public enum State {
        PENDING,
        APPROVED,
        DENIED,
        EXPIRED,
        INVALID
    }
}
