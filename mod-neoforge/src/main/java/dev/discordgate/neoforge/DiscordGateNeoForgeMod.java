package dev.discordgate.neoforge;

import dev.discordgate.core.config.ModConfig;
import dev.discordgate.core.net.HttpBackendClient;
import dev.discordgate.core.net.SseEventSubscriber;
import dev.discordgate.core.session.SessionManager;
import java.io.IOException;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;
import net.neoforged.bus.api.IEventBus;
import net.neoforged.fml.common.Mod;
import net.neoforged.neoforge.common.NeoForge;
import net.neoforged.neoforge.event.CommandEvent;
import net.neoforged.neoforge.event.ServerChatEvent;
import net.neoforged.neoforge.event.entity.living.LivingIncomingDamageEvent;
import net.neoforged.neoforge.event.entity.player.AttackEntityEvent;
import net.neoforged.neoforge.event.entity.player.PlayerEvent;
import net.neoforged.neoforge.event.entity.player.PlayerInteractEvent;
import net.neoforged.neoforge.event.level.block.BreakBlockEvent;
import net.neoforged.neoforge.event.server.ServerStartedEvent;
import net.neoforged.neoforge.event.server.ServerStoppingEvent;
import net.neoforged.neoforge.event.tick.ServerTickEvent;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Thin NeoForge dedicated-server adapter connecting Minecraft 26.x events to DiscordGate core.
 */
@Mod(DiscordGateNeoForgeMod.MOD_ID)
public final class DiscordGateNeoForgeMod {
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

    public DiscordGateNeoForgeMod(IEventBus modBus) {
        try {
            config = NeoForgeConfigLoader.load();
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

        IEventBus bus = NeoForge.EVENT_BUS;
        bus.addListener(this::onServerStarted);
        bus.addListener(this::onServerStopping);
        bus.addListener(this::onPlayerJoin);
        bus.addListener(this::onPlayerLeave);
        bus.addListener(this::onServerTick);
        registerFreezeGuards(bus);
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

    private void onServerTick(ServerTickEvent.Post event) {
        MinecraftServer server = event.getServer();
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

    private static void registerFreezeGuards(IEventBus bus) {
        bus.addListener((ServerChatEvent event) -> {
            if (sessionManager.isQuarantined(event.getPlayer().getUUID())) {
                event.setCanceled(true);
            }
        });

        bus.addListener((CommandEvent event) -> {
            var source = event.getParseResults().getContext().getSource();
            ServerPlayer player = source.getPlayer();
            if (player != null && sessionManager.isQuarantined(player.getUUID())) {
                event.setCanceled(true);
            }
        });

        bus.addListener((BreakBlockEvent event) -> {
            if (event.getPlayer() != null && sessionManager.isQuarantined(event.getPlayer().getUUID())) {
                event.setCanceled(true);
            }
        });

        bus.addListener((PlayerInteractEvent.LeftClickBlock event) -> {
            if (sessionManager.isQuarantined(event.getEntity().getUUID())) {
                event.setCanceled(true);
            }
        });

        bus.addListener((PlayerInteractEvent.RightClickBlock event) -> {
            if (sessionManager.isQuarantined(event.getEntity().getUUID())) {
                event.setCanceled(true);
            }
        });

        bus.addListener((PlayerInteractEvent.RightClickItem event) -> {
            if (sessionManager.isQuarantined(event.getEntity().getUUID())) {
                event.setCanceled(true);
            }
        });

        bus.addListener((PlayerInteractEvent.EntityInteract event) -> {
            if (sessionManager.isQuarantined(event.getEntity().getUUID())) {
                event.setCanceled(true);
            }
        });

        bus.addListener((AttackEntityEvent event) -> {
            if (sessionManager.isQuarantined(event.getEntity().getUUID())) {
                event.setCanceled(true);
            }
        });

        bus.addListener((LivingIncomingDamageEvent event) -> {
            if (event.getEntity() instanceof ServerPlayer sp && sessionManager.isQuarantined(sp.getUUID())) {
                event.setCanceled(true);
            }
        });
    }
}
