package dev.discordgate.core.net;

import dev.discordgate.core.model.JoinResult;
import dev.discordgate.core.model.SessionStatus;
import java.io.IOException;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Loader-independent contract between the Minecraft mod core and the DiscordGate web backend.
 */
public interface BackendClient {
    JoinResult notifyJoin(UUID connectionSessionId, String username, UUID offlineUuid, String playerIp)
            throws IOException, InterruptedException;

    void notifyDisconnect(UUID connectionSessionId, String username)
            throws IOException, InterruptedException;

    SessionStatus checkSessionStatus(UUID connectionSessionId)
            throws IOException, InterruptedException;

    default void sendHeartbeat(List<String> onlineAuthenticatedUsernames)
            throws IOException, InterruptedException {}

    default Optional<Boolean> sendHeartbeatAndReadReturnEffects(List<String> onlineAuthenticatedUsernames)
            throws IOException, InterruptedException {
        sendHeartbeat(onlineAuthenticatedUsernames);
        return Optional.empty();
    }
}
