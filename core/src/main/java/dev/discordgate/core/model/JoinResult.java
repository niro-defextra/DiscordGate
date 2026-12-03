package dev.discordgate.core.model;

public record JoinResult(
        Status status,
        String serverId,
        String username,
        String offlineUuid,
        String code,
        String matchCode,
        String requestId,
        String expiresAt,
        String verifyUrl,
        String approvedAt,
        String approvalNonce,
        String approvalSignature,
        String rejectionReason
) {
    public enum Status {
        UNREGISTERED,
        PENDING_APPROVAL,
        RESUMED,
        REJECTED
    }
}
