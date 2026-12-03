package dev.discordgate.core.model;

public record LoginDeniedEvent(
        String connectionSessionId,
        String username,
        String reason
) {}
