package dev.discordgate.core.config;

import java.util.Objects;

/**
 * Loader-independent configuration loaded from disk (e.g. config/discordgate.properties).
 * No secrets are ever hardcoded in source.
 */
public record ModConfig(
        String backendBaseUrl,
        String apiKeyId,
        String hmacSecret,
        int requestTimeoutSeconds,
        boolean failClosedOnBackendError
) {
    public ModConfig {
        Objects.requireNonNull(backendBaseUrl, "backendBaseUrl");
        Objects.requireNonNull(apiKeyId, "apiKeyId");
        Objects.requireNonNull(hmacSecret, "hmacSecret");
        if (requestTimeoutSeconds <= 0) {
            throw new IllegalArgumentException("requestTimeoutSeconds must be positive");
        }
        backendBaseUrl = backendBaseUrl.endsWith("/")
                ? backendBaseUrl.substring(0, backendBaseUrl.length() - 1)
                : backendBaseUrl;
    }

    public boolean isConfigured() {
        return !backendBaseUrl.isBlank()
                && !apiKeyId.isBlank()
                && !hmacSecret.isBlank()
                && !hmacSecret.startsWith("REPLACE_");
    }
}
