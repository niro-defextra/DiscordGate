package dev.discordgate.fabric;

import dev.discordgate.core.config.ModConfig;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Properties;
import net.fabricmc.loader.api.FabricLoader;

/**
 * Loads DiscordGate configuration from config/discordgate.properties with environment overrides.
 */
public final class FabricConfigLoader {
    private static final String DEFAULT_TEMPLATE = """
            # DiscordGate Server Configuration
            # Never commit real secrets to version control.
            backendBaseUrl=https://your-discordgate-domain.example.com
            apiKeyId=
            hmacSecret=REPLACE_WITH_YOUR_HMAC_SECRET
            requestTimeoutSeconds=5
            failClosedOnBackendError=true
            """;

    private FabricConfigLoader() {}

    public static ModConfig load() throws IOException {
        Path configDir = FabricLoader.getInstance().getConfigDir();
        Files.createDirectories(configDir);
        Path configFile = configDir.resolve("discordgate.properties");

        if (Files.notExists(configFile)) {
            Files.writeString(configFile, DEFAULT_TEMPLATE, StandardCharsets.UTF_8);
        }

        Properties props = new Properties();
        try (InputStream in = Files.newInputStream(configFile)) {
            props.load(in);
        }

        String backendUrl = firstNonBlank(
                System.getenv("DISCORDGATE_BACKEND_URL"),
                props.getProperty("backendBaseUrl"),
                "http://localhost:3000");
        String apiKeyId = firstNonBlank(
                System.getenv("DISCORDGATE_API_KEY_ID"),
                props.getProperty("apiKeyId"),
                "");
        String hmacSecret = firstNonBlank(
                System.getenv("DISCORDGATE_HMAC_SECRET"),
                props.getProperty("hmacSecret"),
                "");
        int timeout = Integer.parseInt(firstNonBlank(
                System.getenv("DISCORDGATE_TIMEOUT_SECONDS"),
                props.getProperty("requestTimeoutSeconds"),
                "5"));
        boolean failClosed = Boolean.parseBoolean(firstNonBlank(
                System.getenv("DISCORDGATE_FAIL_CLOSED"),
                props.getProperty("failClosedOnBackendError"),
                "true"));

        return new ModConfig(backendUrl, apiKeyId, hmacSecret, timeout, failClosed);
    }

    private static String firstNonBlank(String a, String b, String fallback) {
        if (a != null && !a.isBlank()) {
            return a.trim();
        }
        if (b != null && !b.isBlank()) {
            return b.trim();
        }
        return fallback;
    }
}
