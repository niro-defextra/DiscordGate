package dev.discordgate.fabric;

import dev.discordgate.core.config.ModConfig;
import dev.discordgate.core.net.HttpBackendClient;
import dev.discordgate.core.net.SseEventSubscriber;
import dev.discordgate.core.session.SessionManager;
import java.io.IOException;
import net.fabricmc.api.DedicatedServerModInitializer;
import net.fabricmc.fabric.api.entity.event.v1.ServerLivingEntityEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerTickEvents;
import net.fabricmc.fabric.api.event.player.AttackBlockCallback;
import net.fabricmc.fabric.api.event.player.AttackEntityCallback;
import net.fabricmc.fabric.api.event.player.PlayerBlockBreakEvents;
import net.fabricmc.fabric.api.event.player.UseBlockCallback;
import net.fabricmc.fabric.api.event.player.UseEntityCallback;
import net.fabricmc.fabric.api.event.player.UseItemCallback;
import net.fabricmc.fabric.api.message.v1.ServerMessageEvents;
import net.fabricmc.fabric.api.networking.v1.ServerPlayConnectionEvents;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.InteractionResult;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Thin Fabric dedicated-server adapter connecting Minecraft 26.x events to DiscordGate core.
 */
public final class DiscordGateFabricMod implements DedicatedServerModInitializer {
    public static final String MOD_ID = "discordgate";
    public static final Logger LOGGER = LoggerFactory.getLogger("DiscordGate");

    private static volatile ModConfig config;
    private static volatile SessionManager sessionManager;
    private static volatile SseEventSubscriber sseSubscriber;
    private static volatile MinecraftServer activeServer;
    private long tickCounter = 0L;

    public static ModConfig config() {
        return config;
    }

    public static SessionManager sessionManager() {
        return sessionManager;
    }

    @Override
    public void onInitializeServer() {
        try {
            config = FabricConfigLoader.load();
        } catch (IOException e) {
            throw new IllegalStateException("Failed to load DiscordGate configuration", e);
        }

        HttpBackendClient backendClient = new HttpBackendClient(config);
        sessionManager = new SessionManager(
                backendClient,
                config.hmacSecret(),
                session -> {
                    MinecraftServer server = activeServer;
                    if (server != null) {
                        server.execute(() -> FreezeController.onVerifiedInChamber(server, session));
                    }
                },
                (session, reason) -> {
                    MinecraftServer server = activeServer;
                    if (server != null) {
                        server.execute(() -> FreezeController.disconnectDenied(server, session, reason));
                    }
                },
                LOGGER::warn
        );
        sessionManager.setHoldQuarantineUntilPortalExit(true);

        sseSubscriber = new SseEventSubscriber(
                config,
                backendClient,
                sessionManager::onSignedApproval,
                sessionManager::onLoginDenied,
                sessionManager::onServerSettings,
                () -> Thread.ofVirtual().name("discordgate-reconcile").start(sessionManager::reconcilePendingSessions),
                LOGGER::warn
        );

        ServerLifecycleEvents.SERVER_STARTED.register(server -> {
            activeServer = server;
            if (config.isConfigured()) {
                sseSubscriber.start();
                Thread.ofVirtual().name("discordgate-init-hb").start(sessionManager::sendHeartbeat);
                LOGGER.info("DiscordGate enabled (backend: {}).", config.backendBaseUrl());
            } else {
                LOGGER.error("DiscordGate is NOT configured. New logins will be rejected until config/discordgate.properties is set.");
            }
        });

        ServerLifecycleEvents.SERVER_STOPPING.register(server -> {
            if (sseSubscriber != null) {
                sseSubscriber.close();
            }
            activeServer = null;
        });

        ServerPlayConnectionEvents.JOIN.register((handler, sender, server) -> {
            ServerPlayer player = handler.player;
            sessionManager.getSession(player.getUUID()).ifPresentOrElse(session -> {
                if (session.isFrozen()) {
                    FreezeController.applyFreeze(server, player, session);
                } else {
                    FreezeController.sanitizeResumedPlayer(server, player);
                    FreezeController.hideExistingFrozenPlayersFrom(server, player);
                }
            }, () -> FreezeController.hideExistingFrozenPlayersFrom(server, player));
        });

        ServerPlayConnectionEvents.DISCONNECT.register((handler, server) -> {
            FreezeController.cleanupPlayerState(server, handler.player.getUUID());
            sessionManager.onDisconnect(handler.player.getUUID());
        });

        ServerTickEvents.END_SERVER_TICK.register(server -> {
            tickCounter++;
            boolean hasFrozen = false;
            for (ServerPlayer player : server.getPlayerList().getPlayers()) {
                var opt = sessionManager.getSession(player.getUUID());
                if (opt.isPresent()) {
                    var session = opt.get();
                    if (session.isFrozen()) {
                        hasFrozen = true;
                        FreezeController.tickFrozenHud(player, session, tickCounter);
                        if (tickCounter % 400 == 0) {
                            FreezeController.sendVerificationPrompt(player, session);
                        }
                    } else if (session.isAwaitingPortalEntry()) {
                        FreezeController.tickAwaitingPortal(server, player, session, tickCounter);
                    }
                }
            }
            if (hasFrozen && tickCounter % 20 == 0) {
                sessionManager.enforceLocalExpirations(10_000L);
            }
            if (hasFrozen && tickCounter % 100 == 0) {
                Thread.ofVirtual().name("discordgate-poll-fallback").start(sessionManager::reconcilePendingSessions);
            }
            if (config.isConfigured() && tickCounter % 300 == 0) {
                Thread.ofVirtual().name("discordgate-heartbeat").start(sessionManager::sendHeartbeat);
            }
        });

        registerFreezeGuards();
    }

    private static void registerFreezeGuards() {
        ServerMessageEvents.ALLOW_CHAT_MESSAGE.register((message, sender, boundChatType) ->
                !sessionManager.isQuarantined(sender.getUUID()));

        ServerMessageEvents.ALLOW_COMMAND_MESSAGE.register((message, source, boundChatType) -> {
            ServerPlayer player = source.getPlayer();
            return player == null || !sessionManager.isQuarantined(player.getUUID());
        });

        PlayerBlockBreakEvents.BEFORE.register((world, player, pos, state, blockEntity) ->
                !sessionManager.isQuarantined(player.getUUID()));

        AttackBlockCallback.EVENT.register((player, world, hand, pos, direction) ->
                sessionManager.isQuarantined(player.getUUID()) ? InteractionResult.FAIL : InteractionResult.PASS);

        AttackEntityCallback.EVENT.register((player, world, hand, entity, hitResult) ->
                sessionManager.isQuarantined(player.getUUID()) ? InteractionResult.FAIL : InteractionResult.PASS);

        UseBlockCallback.EVENT.register((player, world, hand, hitResult) ->
                sessionManager.isQuarantined(player.getUUID()) ? InteractionResult.FAIL : InteractionResult.PASS);

        UseEntityCallback.EVENT.register((player, world, hand, entity, hitResult) ->
                sessionManager.isQuarantined(player.getUUID()) ? InteractionResult.FAIL : InteractionResult.PASS);

        UseItemCallback.EVENT.register((player, world, hand) ->
                sessionManager.isQuarantined(player.getUUID()) ? InteractionResult.FAIL : InteractionResult.PASS);

        ServerLivingEntityEvents.ALLOW_DAMAGE.register((entity, source, amount) ->
                !(entity instanceof ServerPlayer sp && sessionManager.isQuarantined(sp.getUUID())));
    }
}
