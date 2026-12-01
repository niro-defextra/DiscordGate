package dev.discordgate.core.model;

/**
 * Signed approval event pushed via SSE (or returned by status poll) when registration or relogin succeeds.
 */
public record SignedApprovalEvent(
        String connectionSessionId,
        String username,
        String offlineUuid,
        String approvedAt,
        String approvalNonce,
        String approvalSignature
) {}
