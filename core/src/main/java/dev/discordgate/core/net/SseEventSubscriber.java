package dev.discordgate.core.net;

import com.google.gson.Gson;
import dev.discordgate.core.config.ModConfig;
import dev.discordgate.core.model.LoginDeniedEvent;
import dev.discordgate.core.model.ServerSettingsEvent;
import dev.discordgate.core.model.SignedApprovalEvent;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;

/**
 * Maintains an outbound HTTPS Server-Sent Events stream from the mod to the backend
 * to receive instant player_linked, login_approved, and login_denied notifications.
 */
public final class SseEventSubscriber implements AutoCloseable {
    private static final Gson GSON = new Gson();
    private final HttpBackendClient backendClient;
    private final Consumer<SignedApprovalEvent> onApproved;
    private final Consumer<LoginDeniedEvent> onDenied;
    private final Consumer<ServerSettingsEvent> onServerSettings;
    private final Runnable onConnected;
    private final Consumer<String> logger;
    private final AtomicBoolean running = new AtomicBoolean(false);
    private final HttpClient httpClient;
    private Thread workerThread;

    public SseEventSubscriber(
            ModConfig config,
            HttpBackendClient backendClient,
            Consumer<SignedApprovalEvent> onApproved,
            Consumer<LoginDeniedEvent> onDenied,
            Runnable onConnected,
            Consumer<String> logger
    ) {
        this(config, backendClient, onApproved, onDenied, ignored -> {}, onConnected, logger);
    }

    public SseEventSubscriber(
            ModConfig config,
            HttpBackendClient backendClient,
            Consumer<SignedApprovalEvent> onApproved,
            Consumer<LoginDeniedEvent> onDenied,
            Consumer<ServerSettingsEvent> onServerSettings,
            Runnable onConnected,
            Consumer<String> logger
    ) {
        this.backendClient = backendClient;
        this.onApproved = onApproved;
        this.onDenied = onDenied;
        this.onServerSettings = onServerSettings;
        this.onConnected = onConnected;
        this.logger = logger;
        this.httpClient = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(config.requestTimeoutSeconds()))
                .build();
    }

    public void start() {
        if (!running.compareAndSet(false, true)) {
            return;
        }
        workerThread = Thread.ofVirtual().name("discordgate-sse").start(this::runLoop);
    }

    private void runLoop() {
        long backoffMs = 1_000L;
        while (running.get()) {
            try {
                HttpRequest request = backendClient
                        .newSignedRequestBuilder("GET", "/api/v1/mod/events", new byte[0])
                        .header("Accept", "text/event-stream")
                        .GET()
                        .build();

                HttpResponse<java.io.InputStream> response =
                        httpClient.send(request, HttpResponse.BodyHandlers.ofInputStream());

                if (response.statusCode() != 200) {
                    logger.accept("DiscordGate SSE returned HTTP " + response.statusCode() + "; retrying...");
                    sleepQuietly(backoffMs);
                    backoffMs = Math.min(backoffMs * 2, 30_000L);
                    continue;
                }

                backoffMs = 1_000L;
                onConnected.run();

                try (BufferedReader reader = new BufferedReader(
                        new InputStreamReader(response.body(), StandardCharsets.UTF_8))) {
                    String currentEvent = null;
                    StringBuilder dataBuf = new StringBuilder();
                    String line;
                    while (running.get() && (line = reader.readLine()) != null) {
                        if (line.isEmpty()) {
                            dispatchEvent(currentEvent, dataBuf.toString());
                            currentEvent = null;
                            dataBuf.setLength(0);
                        } else if (line.startsWith(":")) {
                            // SSE keepalive comment
                        } else if (line.startsWith("event:")) {
                            currentEvent = line.substring(6).trim();
                        } else if (line.startsWith("data:")) {
                            if (!dataBuf.isEmpty()) {
                                dataBuf.append('\n');
                            }
                            dataBuf.append(line.substring(5).trim());
                        }
                    }
                }
            } catch (Exception e) {
                if (running.get()) {
                    logger.accept("DiscordGate SSE connection error: " + e.getMessage());
                    sleepQuietly(backoffMs);
                    backoffMs = Math.min(backoffMs * 2, 30_000L);
                }
            }
        }
    }

    private void dispatchEvent(String eventName, String json) {
        if (json.isEmpty() || eventName == null) {
            return;
        }
        if ("player_linked".equals(eventName) || "login_approved".equals(eventName)) {
            SignedApprovalEvent event = GSON.fromJson(json, SignedApprovalEvent.class);
            if (event != null) {
                onApproved.accept(event);
            }
        } else if ("login_denied".equals(eventName)) {
            LoginDeniedEvent event = GSON.fromJson(json, LoginDeniedEvent.class);
            if (event != null) {
                onDenied.accept(event);
            }
        } else if ("server_settings".equals(eventName)) {
            ServerSettingsEvent event = GSON.fromJson(json, ServerSettingsEvent.class);
            if (event != null) {
                onServerSettings.accept(event);
            }
        }
    }

    private static void sleepQuietly(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
    }

    @Override
    public void close() {
        running.set(false);
        if (workerThread != null) {
            workerThread.interrupt();
        }
    }
}
