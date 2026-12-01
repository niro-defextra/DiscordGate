package dev.discordgate.core.model;

/**
 * Notification delivered when a pending login request is denied, locked out, or expired.
 */
public record LoginDeniedEvent(
        String connectionSessionId,
        String username,
        String reason
) {}
