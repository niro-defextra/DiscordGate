package dev.discordgate.forge;

import dev.discordgate.core.config.ModConfig;
import dev.discordgate.core.net.HttpBackendClient;
import dev.discordgate.core.net.SseEventSubscriber;
import dev.discordgate.core.session.SessionManager;
import java.io.IOException;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;
import net.minecraftforge.event.CommandEvent;
import net.minecraftforge.event.ServerChatEvent;
import net.minecraftforge.event.TickEvent;
import net.minecraftforge.event.entity.living.LivingAttackEvent;
import net.minecraftforge.event.entity.player.AttackEntityEvent;
import net.minecraftforge.event.entity.player.PlayerEvent;
import net.minecraftforge.event.entity.player.PlayerInteractEvent;
import net.minecraftforge.event.level.BlockEvent;
import net.minecraftforge.event.server.ServerStartedEvent;
import net.minecraftforge.event.server.ServerStoppingEvent;
import net.minecraftforge.fml.common.Mod;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Thin Forge dedicated-server adapter connecting Minecraft 26.x EventBus 7 events to DiscordGate core.
 */
@Mod(DiscordGateForgeMod.MOD_ID)
public final class DiscordGateForgeMod {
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

    public DiscordGateForgeMod() {
        try {
            config = ForgeConfigLoader.load();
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

        ServerStartedEvent.BUS.addListener(this::onServerStarted);
        ServerStoppingEvent.BUS.addListener(this::onServerStopping);
        PlayerEvent.PlayerLoggedInEvent.BUS.addListener(this::onPlayerJoin);
        PlayerEvent.PlayerLoggedOutEvent.BUS.addListener(this::onPlayerLeave);
        TickEvent.ServerTickEvent.Post.BUS.addListener(this::onServerTick);
        registerFreezeGuards();
    }

    private void onServerStarted(ServerStartedEvent event) {
        activeServer = event.getServer();
        if (config.isConfigured()) {
            sseSubscriber.start();
            Thread.ofVirtual().name("discordgate-init-hb").start(sessionManager::sendHeartbeat);
            LOGGER.info("DiscordGate enabled (backend: {}).", config.backendBaseUrl());
        } else {
            LOGGER.error("DiscordGate is NOT configured. New logins will be rejected until config/discordgate.properties is set.");
        }
    }

    private void onServerStopping(ServerStoppingEvent event) {
        if (sseSubscriber != null) {
            sseSubscriber.close();
        }
        activeServer = null;
    }

    private void onPlayerJoin(PlayerEvent.PlayerLoggedInEvent event) {
        if (!(event.getEntity() instanceof ServerPlayer player)) {
            return;
        }
        MinecraftServer server = activeServer;
        if (server == null) {
            return;
        }
        sessionManager.getSession(player.getUUID()).ifPresentOrElse(session -> {
            if (session.isFrozen()) {
                FreezeController.applyFreeze(server, player, session);
            } else {
                FreezeController.sanitizeResumedPlayer(server, player);
                FreezeController.hideExistingFrozenPlayersFrom(server, player);
            }
        }, () -> FreezeController.hideExistingFrozenPlayersFrom(server, player));
    }

    private void onPlayerLeave(PlayerEvent.PlayerLoggedOutEvent event) {
        if (event.getEntity() instanceof ServerPlayer player) {
            FreezeController.cleanupPlayerState(activeServer, player.getUUID());
            sessionManager.onDisconnect(player.getUUID());
        }
    }

    private void onServerTick(TickEvent.ServerTickEvent.Post event) {
        MinecraftServer server = event.server();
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
    }

    private static void registerFreezeGuards() {
        ServerChatEvent.BUS.addListener((ServerChatEvent event) ->
                sessionManager.isQuarantined(event.getPlayer().getUUID()));

        CommandEvent.BUS.addListener((CommandEvent event) -> {
            ServerPlayer player = event.getParseResults().getContext().getSource().getPlayer();
            return player != null && sessionManager.isQuarantined(player.getUUID());
        });

        BlockEvent.BreakEvent.BUS.addListener((BlockEvent.BreakEvent event) ->
                event.getPlayer() != null && sessionManager.isQuarantined(event.getPlayer().getUUID()));

        PlayerInteractEvent.LeftClickBlock.BUS.addListener((PlayerInteractEvent.LeftClickBlock event) ->
                sessionManager.isQuarantined(event.getEntity().getUUID()));

        PlayerInteractEvent.RightClickBlock.BUS.addListener((PlayerInteractEvent.RightClickBlock event) ->
                sessionManager.isQuarantined(event.getEntity().getUUID()));

        PlayerInteractEvent.RightClickItem.BUS.addListener((PlayerInteractEvent.RightClickItem event) ->
                sessionManager.isQuarantined(event.getEntity().getUUID()));

        PlayerInteractEvent.EntityInteractSpecific.BUS.addListener((PlayerInteractEvent.EntityInteractSpecific event) ->
                sessionManager.isQuarantined(event.getEntity().getUUID()));

        AttackEntityEvent.BUS.addListener((AttackEntityEvent event) ->
                sessionManager.isQuarantined(event.getEntity().getUUID()));

        LivingAttackEvent.BUS.addListener((LivingAttackEvent event) ->
                event.getEntity() instanceof ServerPlayer sp && sessionManager.isQuarantined(sp.getUUID()));
    }
}
