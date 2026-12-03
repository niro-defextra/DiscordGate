package dev.discordgate.core.model;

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
