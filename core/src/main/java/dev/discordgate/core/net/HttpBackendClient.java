package dev.discordgate.core.net;

import com.google.gson.Gson;
import com.google.gson.JsonObject;
import dev.discordgate.core.config.ModConfig;
import dev.discordgate.core.crypto.HmacSigner;
import dev.discordgate.core.model.JoinResult;
import dev.discordgate.core.model.SessionStatus;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Java 25 HttpClient implementation using HMAC-SHA256 authentication over HTTPS.
 */
public final class HttpBackendClient implements BackendClient {
    private static final Gson GSON = new Gson();
    private final ModConfig config;
    private final HttpClient httpClient;

    public HttpBackendClient(ModConfig config) {
        this.config = config;
        this.httpClient = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(config.requestTimeoutSeconds()))
                .build();
    }

    @Override
    public JoinResult notifyJoin(UUID connectionSessionId, String username, UUID offlineUuid, String playerIp)
            throws IOException, InterruptedException {
        JsonObject payload = new JsonObject();
        payload.addProperty("connectionSessionId", connectionSessionId.toString());
        payload.addProperty("username", username);
        payload.addProperty("offlineUuid", offlineUuid.toString());
        payload.addProperty("playerIp", playerIp);

        HttpResponse<String> response = sendSigned("POST", "/api/v1/mod/session/join", GSON.toJson(payload));
        if (response.statusCode() != 200) {
            throw new IOException("Backend /session/join returned HTTP " + response.statusCode());
        }

        JsonObject json = GSON.fromJson(response.body(), JsonObject.class);
        JoinResult.Status status = JoinResult.Status.valueOf(json.get("status").getAsString());

        return switch (status) {
            case UNREGISTERED -> new JoinResult(
                    status,
                    optString(json, "serverId"),
                    username,
                    offlineUuid.toString(),
                    optString(json, "code"),
                    null,
                    null,
                    optString(json, "expiresAt"),
                    optString(json, "verifyUrl"),
                    null,
                    null,
                    null,
                    null
            );
            case PENDING_APPROVAL -> new JoinResult(
                    status,
                    optString(json, "serverId"),
                    username,
                    offlineUuid.toString(),
                    null,
                    optString(json, "matchCode"),
                    optString(json, "requestId"),
                    optString(json, "expiresAt"),
                    optString(json, "verifyUrl"),
                    null,
                    null,
                    null,
                    null
            );
            case RESUMED -> new JoinResult(
                    status,
                    optString(json, "serverId"),
                    optString(json, "username"),
                    optString(json, "offlineUuid"),
                    null,
                    null,
                    null,
                    null,
                    null,
                    optString(json, "approvedAt"),
                    optString(json, "approvalNonce"),
                    optString(json, "approvalSignature"),
                    null
            );
            case REJECTED -> new JoinResult(
                    status,
                    null,
                    username,
                    offlineUuid.toString(),
                    null,
                    null,
                    null,
                    null,
                    null,
                    null,
                    null,
                    null,
                    optString(json, "reason")
            );
        };
    }

    @Override
    public void notifyDisconnect(UUID connectionSessionId, String username)
            throws IOException, InterruptedException {
        JsonObject payload = new JsonObject();
        payload.addProperty("connectionSessionId", connectionSessionId.toString());
        payload.addProperty("username", username);

        HttpResponse<String> response = sendSigned("POST", "/api/v1/mod/session/disconnect", GSON.toJson(payload));
        if (response.statusCode() != 200) {
            throw new IOException("Backend /session/disconnect returned HTTP " + response.statusCode());
        }
    }

    @Override
    public SessionStatus checkSessionStatus(UUID connectionSessionId)
            throws IOException, InterruptedException {
        String path = "/api/v1/mod/session/" + connectionSessionId;
        HttpResponse<String> response = sendSigned("GET", path, null);
        if (response.statusCode() != 200) {
            throw new IOException("Backend session status returned HTTP " + response.statusCode());
        }

        JsonObject json = GSON.fromJson(response.body(), JsonObject.class);
        SessionStatus.State state = SessionStatus.State.valueOf(json.get("status").getAsString());
        if (state == SessionStatus.State.APPROVED) {
            return new SessionStatus(
                    state,
                    optString(json, "username"),
                    optString(json, "offlineUuid"),
                    optString(json, "approvedAt"),
                    optString(json, "approvalNonce"),
                    optString(json, "approvalSignature")
            );
        }
        return new SessionStatus(state, null, null, null, null, null);
    }

    @Override
    public void sendHeartbeat(List<String> onlineAuthenticatedUsernames)
            throws IOException, InterruptedException {
        sendHeartbeatAndReadReturnEffects(onlineAuthenticatedUsernames);
    }

    @Override
    public Optional<Boolean> sendHeartbeatAndReadReturnEffects(List<String> onlineAuthenticatedUsernames)
            throws IOException, InterruptedException {
        JsonObject payload = new JsonObject();
        var array = new com.google.gson.JsonArray();
        for (String name : onlineAuthenticatedUsernames) {
            array.add(name);
        }
        payload.add("onlineUsernames", array);
        HttpResponse<String> response = sendSigned("POST", "/api/v1/mod/heartbeat", GSON.toJson(payload));
        if (response.statusCode() != 200) {
            throw new IOException("Backend /heartbeat returned HTTP " + response.statusCode());
        }
        try {
            JsonObject json = GSON.fromJson(response.body(), JsonObject.class);
            if (json != null && json.has("returnEffectsEnabled") && !json.get("returnEffectsEnabled").isJsonNull()) {
                return Optional.of(json.get("returnEffectsEnabled").getAsBoolean());
            }
        } catch (Exception ignored) {
            // Keep prior setting if response omits optional settings field
        }
        return Optional.empty();
    }

    public HttpRequest.Builder newSignedRequestBuilder(String method, String pathAndQuery, byte[] bodyBytes) {
        String timestamp = String.valueOf(Instant.now().getEpochSecond());
        String nonce = HmacSigner.generateNonce();
        String signature = HmacSigner.sign(
                config.hmacSecret(),
                method,
                pathAndQuery,
                timestamp,
                nonce,
                bodyBytes
        );

        return HttpRequest.newBuilder()
                .uri(URI.create(config.backendBaseUrl() + pathAndQuery))
                .header("X-DG-Key-Id", config.apiKeyId())
                .header("X-DG-Timestamp", timestamp)
                .header("X-DG-Nonce", nonce)
                .header("X-DG-Signature", signature);
    }

    private HttpResponse<String> sendSigned(String method, String pathAndQuery, String jsonBody)
            throws IOException, InterruptedException {
        byte[] bodyBytes = jsonBody == null ? new byte[0] : jsonBody.getBytes(StandardCharsets.UTF_8);
        HttpRequest.Builder builder = newSignedRequestBuilder(method, pathAndQuery, bodyBytes)
                .timeout(Duration.ofSeconds(config.requestTimeoutSeconds()));

        if ("POST".equals(method)) {
            builder.header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofByteArray(bodyBytes));
        } else {
            builder.GET();
        }
        return httpClient.send(builder.build(), HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
    }

    private static String optString(JsonObject obj, String key) {
        return obj.has(key) && !obj.get(key).isJsonNull() ? obj.get(key).getAsString() : null;
    }
}
