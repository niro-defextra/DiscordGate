package dev.discordgate.core.model;

public record SignedApprovalEvent(
        String connectionSessionId,
        String username,
        String offlineUuid,
        String approvedAt,
        String approvalNonce,
        String approvalSignature
) {}
