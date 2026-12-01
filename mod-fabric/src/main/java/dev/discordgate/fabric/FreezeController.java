package dev.discordgate.fabric;

import dev.discordgate.core.session.PlayerSession;
import dev.discordgate.core.session.SessionManager;
import java.net.URI;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import net.minecraft.ChatFormatting;
import net.minecraft.core.BlockPos;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.network.chat.ClickEvent;
import net.minecraft.network.chat.Component;
import net.minecraft.network.protocol.game.ClientboundClearTitlesPacket;
import net.minecraft.network.protocol.game.ClientboundPlayerInfoRemovePacket;
import net.minecraft.network.protocol.game.ClientboundPlayerInfoUpdatePacket;
import net.minecraft.network.protocol.game.ClientboundSetSubtitleTextPacket;
import net.minecraft.network.protocol.game.ClientboundSetTitleTextPacket;
import net.minecraft.network.protocol.game.ClientboundSetTitlesAnimationPacket;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerBossEvent;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.players.PlayerList;
import net.minecraft.sounds.SoundEvents;
import net.minecraft.sounds.SoundSource;
import net.minecraft.util.ProblemReporter;
import net.minecraft.world.BossEvent;
import net.minecraft.world.effect.MobEffectInstance;
import net.minecraft.world.effect.MobEffects;
import net.minecraft.world.level.GameType;
import net.minecraft.world.level.levelgen.Heightmap;
import net.minecraft.world.level.storage.LevelData;
import net.minecraft.world.level.storage.TagValueInput;
import net.minecraft.world.level.storage.ValueInput;
import net.minecraft.world.phys.Vec3;

/**
 * Applies and lifts the server-side quarantine sanctuary, persistent HUD, and visibility restrictions.
 */
public final class FreezeController {
    private static final ConcurrentHashMap<UUID, ServerBossEvent> BOSS_BARS = new ConcurrentHashMap<>();

    private FreezeController() {}

    public static void applyFreeze(MinecraftServer server, ServerPlayer player, PlayerSession session) {
        QuarantineChamberManager.ChamberBounds chamber = QuarantineChamberManager.ensureChamber(server, player.getUUID());
        session.setAnchor(
                chamber.spawnX(),
                chamber.spawnY(),
                chamber.spawnZ(),
                180.0f,
                -4.0f
        );

        player.setGameMode(GameType.ADVENTURE);
        player.setInvisible(true);
        player.setNoGravity(false);
        player.setDeltaMovement(Vec3.ZERO);
        player.teleportTo(
                server.overworld(),
                chamber.spawnX(),
                chamber.spawnY(),
                chamber.spawnZ(),
                Set.of(),
                180.0f,
                -4.0f,
                true
        );

        ClientboundPlayerInfoRemovePacket hideNewPlayer = new ClientboundPlayerInfoRemovePacket(List.of(player.getUUID()));
        for (ServerPlayer other : server.getPlayerList().getPlayers()) {
            if (other != player) {
                other.connection.send(hideNewPlayer);
            }
        }

        hideExistingFrozenPlayersFrom(server, player);
        attachBossBar(player, session);
        sendPersistentTitle(player, session);
        sendActionBarReminder(player, session);
        sendVerificationPrompt(player, session);
    }

    public static void hideExistingFrozenPlayersFrom(MinecraftServer server, ServerPlayer viewer) {
        SessionManager manager = DiscordGateFabricMod.sessionManager();
        if (manager == null) {
            return;
        }
        List<UUID> frozenIds = server.getPlayerList().getPlayers().stream()
                .filter(other -> other != viewer && manager.isQuarantined(other.getUUID()))
                .map(ServerPlayer::getUUID)
                .toList();
        if (!frozenIds.isEmpty()) {
            viewer.connection.send(new ClientboundPlayerInfoRemovePacket(frozenIds));
        }
    }

    public static void enforceChamberBounds(ServerPlayer player) {
        QuarantineChamberManager.enforceBounds(player);
    }

    public static void tickFrozenHud(ServerPlayer player, PlayerSession session, long tickCounter) {
        enforceChamberBounds(player);
        if (tickCounter % 20 == 0) {
            sendActionBarReminder(player, session);
        }
        if (tickCounter % 80 == 0) {
            sendPersistentTitle(player, session);
        }
    }

    public static void onVerifiedInChamber(MinecraftServer server, PlayerSession session) {
        ServerPlayer player = server.getPlayerList().getPlayer(session.playerUuid());
        if (player == null) {
            session.setAwaitingPortalEntry(false);
            cleanupPlayerState(server, session.playerUuid());
            return;
        }

        QuarantineChamberManager.ensureChamber(server, player.getUUID());
        QuarantineChamberManager.openPortalArchway(server.overworld(), player.getUUID());
        server.overworld().playSound(
                null,
                player.getX(),
                player.getY(),
                player.getZ(),
                SoundEvents.PLAYER_LEVELUP,
                SoundSource.PLAYERS,
                0.9f,
                1.15f
        );

        ServerBossEvent bar = BOSS_BARS.get(player.getUUID());
        if (bar != null) {
            bar.setColor(BossEvent.BossBarColor.GREEN);
            bar.setName(Component.literal("DiscordGate — Verified! Walk through the Obsidian Portal")
                    .withStyle(ChatFormatting.GREEN, ChatFormatting.BOLD));
            bar.setProgress(1.0f);
        }

        sendPortalOpenTitle(player);
        sendPortalOpenActionBar(player);
        player.sendSystemMessage(
                Component.literal("DiscordGate: Verified! Walk through the glowing Obsidian Portal ahead to enter the world.")
                        .withStyle(ChatFormatting.GREEN, ChatFormatting.BOLD)
        );
    }

    public static void tickAwaitingPortal(
            MinecraftServer server,
            ServerPlayer player,
            PlayerSession session,
            long tickCounter
    ) {
        if (QuarantineChamberManager.isInsidePortal(player)) {
            completePortalEntry(server, player, session);
            return;
        }

        enforceChamberBounds(player);
        if (tickCounter % 2 == 0) {
            QuarantineChamberManager.ChamberBounds bounds = QuarantineChamberManager.getBounds(player.getUUID());
            QuarantineChamberManager.spawnPortalParticles(server.overworld(), bounds, 12);
        }
        if (tickCounter % 20 == 0) {
            sendPortalOpenActionBar(player);
        }
        if (tickCounter % 80 == 0) {
            sendPortalOpenTitle(player);
        }
    }

    private static void sendPortalOpenTitle(ServerPlayer player) {
        player.connection.send(new ClientboundSetTitlesAnimationPacket(0, 120, 0));
        player.connection.send(new ClientboundSetTitleTextPacket(
                Component.literal("Verified!").withStyle(ChatFormatting.GREEN, ChatFormatting.BOLD)
        ));
        player.connection.send(new ClientboundSetSubtitleTextPacket(
                Component.literal("Walk through the Obsidian Portal ahead").withStyle(ChatFormatting.AQUA)
        ));
    }

    private static void sendPortalOpenActionBar(ServerPlayer player) {
        player.sendSystemMessage(
                Component.literal("Portal Open! ")
                        .withStyle(ChatFormatting.GREEN, ChatFormatting.BOLD)
                        .append(Component.literal("Walk into the Obsidian Gate ahead to enter the world")
                                .withStyle(ChatFormatting.WHITE)),
                true
        );
    }

    public static void cleanupPlayerState(MinecraftServer server, UUID playerUuid) {
        ServerBossEvent bar = BOSS_BARS.remove(playerUuid);
        if (bar != null) {
            bar.removeAllPlayers();
            bar.setVisible(false);
        }
        QuarantineChamberManager.releaseChamber(server, playerUuid);
    }

    private static void attachBossBar(ServerPlayer player, PlayerSession session) {
        String code = session.isPendingApproval() ? session.matchCode() : session.registrationCode();
        String label = session.isPendingApproval()
                ? "DiscordGate — Approve Login · Code: " + code
                : "DiscordGate — Link Account · Code: " + code;
        ServerBossEvent bar = BOSS_BARS.computeIfAbsent(
                player.getUUID(),
                id -> new ServerBossEvent(
                        UUID.randomUUID(),
                        Component.literal(label).withStyle(ChatFormatting.GREEN, ChatFormatting.BOLD),
                        session.isPendingApproval() ? BossEvent.BossBarColor.YELLOW : BossEvent.BossBarColor.GREEN,
                        BossEvent.BossBarOverlay.PROGRESS
                )
        );
        bar.setName(Component.literal(label).withStyle(ChatFormatting.GREEN, ChatFormatting.BOLD));
        bar.setProgress(1.0f);
        bar.setVisible(true);
        bar.addPlayer(player);
    }

    private static void sendPersistentTitle(ServerPlayer player, PlayerSession session) {
        String code = session.isPendingApproval() ? session.matchCode() : session.registrationCode();
        String sub = session.isPendingApproval()
                ? "Verify login via Discord · Match code: " + code
                : "Verify via Discord to enter · Code: " + code;
        player.connection.send(new ClientboundSetTitlesAnimationPacket(0, 120, 0));
        player.connection.send(new ClientboundSetTitleTextPacket(
                Component.literal("DiscordGate").withStyle(ChatFormatting.GREEN, ChatFormatting.BOLD)
        ));
        player.connection.send(new ClientboundSetSubtitleTextPacket(
                Component.literal(sub).withStyle(ChatFormatting.YELLOW)
        ));
    }

    private static void sendActionBarReminder(ServerPlayer player, PlayerSession session) {
        String code = session.isPendingApproval() ? session.matchCode() : session.registrationCode();
        player.sendSystemMessage(
                Component.literal("DiscordGate ")
                        .withStyle(ChatFormatting.GREEN, ChatFormatting.BOLD)
                        .append(Component.literal("· Code: ").withStyle(ChatFormatting.GRAY))
                        .append(Component.literal(code).withStyle(ChatFormatting.AQUA, ChatFormatting.BOLD))
                        .append(Component.literal(" · Click link in chat").withStyle(ChatFormatting.WHITE)),
                true
        );
    }

    public static void sendVerificationPrompt(ServerPlayer player, PlayerSession session) {
        player.sendSystemMessage(Component.literal("========================================").withStyle(ChatFormatting.GOLD));
        if (session.isPendingApproval()) {
            player.sendSystemMessage(
                    Component.literal("DiscordGate Login Approval Required").withStyle(ChatFormatting.YELLOW, ChatFormatting.BOLD));
            player.sendSystemMessage(
                    Component.literal("Approve this login on the website using match code: ")
                            .withStyle(ChatFormatting.WHITE)
                            .append(Component.literal(session.matchCode()).withStyle(ChatFormatting.AQUA, ChatFormatting.BOLD)));
        } else {
            player.sendSystemMessage(
                    Component.literal("DiscordGate Verification Required").withStyle(ChatFormatting.YELLOW, ChatFormatting.BOLD));
            player.sendSystemMessage(
                    Component.literal("Click the link below to link your Discord account and enter the world.").withStyle(ChatFormatting.GRAY));
            player.sendSystemMessage(
                    Component.literal("Your registration code: ")
                            .withStyle(ChatFormatting.WHITE)
                            .append(Component.literal(session.registrationCode()).withStyle(ChatFormatting.GREEN, ChatFormatting.BOLD)));
        }

        Component urlLine = Component.literal("Verify Link: ")
                .withStyle(ChatFormatting.WHITE)
                .append(Component.literal(session.verifyUrl())
                        .withStyle(style -> style
                                .withColor(ChatFormatting.AQUA)
                                .withUnderlined(true)
                                .withClickEvent(new ClickEvent.OpenUrl(URI.create(session.verifyUrl())))));
        player.sendSystemMessage(urlLine);
        player.sendSystemMessage(Component.literal("========================================").withStyle(ChatFormatting.GOLD));
    }

    public static void disconnectDenied(MinecraftServer server, PlayerSession session, String reason) {
        cleanupPlayerState(server, session.playerUuid());
        ServerPlayer player = server.getPlayerList().getPlayer(session.playerUuid());
        if (player != null) {
            player.connection.disconnect(Component.literal(reason));
        }
    }

    public static void completePortalEntry(MinecraftServer server, ServerPlayer player, PlayerSession session) {
        // Clear quarantine BEFORE loadPlayerData so PlayerListMixin loads the player's real .dat file
        session.setAwaitingPortalEntry(false);
        cleanupPlayerState(server, session.playerUuid());

        player.connection.send(new ClientboundClearTitlesPacket(true));
        player.sendSystemMessage(Component.empty(), true);
        player.setInvisible(false);
        player.setNoGravity(false);
        player.resetFallDistance();
        player.setDeltaMovement(Vec3.ZERO);

        PlayerList playerList = server.getPlayerList();
        Optional<CompoundTag> savedData = playerList.loadPlayerData(player.nameAndId());
        if (savedData.isPresent()) {
            ValueInput input = TagValueInput.create(
                    ProblemReporter.DISCARDING,
                    server.registryAccess(),
                    savedData.get()
            );
            ServerPlayer.SavedPosition savedPos = input.read(ServerPlayer.SavedPosition.MAP_CODEC)
                    .orElse(ServerPlayer.SavedPosition.EMPTY);

            player.load(input);
            player.loadAndSpawnEnderPearls(input);
            player.loadAndSpawnParentVehicle(input);

            GameType loadedMode = player.gameMode.getGameModeForPlayer();
            if (loadedMode == GameType.ADVENTURE && server.getDefaultGameType() != GameType.ADVENTURE) {
                // Guard against legacy .dat saves that captured Adventure mode while quarantined
                loadedMode = server.getDefaultGameType();
            }
            player.gameMode.changeGameModeForPlayer(GameType.ADVENTURE);
            player.setGameMode(loadedMode);

            ServerLevel overworld = server.overworld();
            ServerLevel targetLevel = savedPos.dimension()
                    .map(server::getLevel)
                    .orElse(overworld);
            if (targetLevel == null) {
                targetLevel = overworld;
            }

            Vec3 rawPos = savedPos.position().orElse(null);
            float yaw;
            float pitch;
            Vec3 destPos;
            if (rawPos == null || QuarantineChamberManager.isInQuarantineRegion(rawPos.x, rawPos.z)) {
                // Guard against stale/corrupted quarantine coordinates in older .dat saves
                targetLevel = overworld;
                LevelData.RespawnData respawn = overworld.getRespawnData();
                destPos = defaultSpawnVec(overworld);
                yaw = respawn.yaw();
                pitch = respawn.pitch();
            } else {
                destPos = rawPos;
                yaw = savedPos.rotation().map(r -> r.y).orElse(0.0f);
                pitch = savedPos.rotation().map(r -> r.x).orElse(0.0f);
            }

            targetLevel.getChunkAt(BlockPos.containing(destPos.x, destPos.y, destPos.z));
            player.resetFallDistance();
            player.setDeltaMovement(Vec3.ZERO);
            player.setNoGravity(false);
            player.teleportTo(targetLevel, destPos.x, destPos.y, destPos.z, Set.of(), yaw, pitch, true);
        } else {
            // Brand-new player: leave quarantine sky chamber and land safely at real world spawn
            ServerLevel overworld = server.overworld();
            LevelData.RespawnData respawn = overworld.getRespawnData();
            Vec3 spawnPos = defaultSpawnVec(overworld);
            player.setGameMode(server.getDefaultGameType());
            player.resetFallDistance();
            player.setDeltaMovement(Vec3.ZERO);
            player.setNoGravity(false);
            player.teleportTo(overworld, spawnPos.x, spawnPos.y, spawnPos.z, Set.of(), respawn.yaw(), respawn.pitch(), true);
        }

        player.resetFallDistance();
        player.setDeltaMovement(Vec3.ZERO);

        SessionManager manager = DiscordGateFabricMod.sessionManager();
        if (manager != null && manager.isReturnEffectsEnabled()) {
            player.addEffect(new MobEffectInstance(MobEffects.SLOW_FALLING, 200, 0, false, true));
            player.addEffect(new MobEffectInstance(MobEffects.RESISTANCE, 200, 4, false, true));
            player.addEffect(new MobEffectInstance(MobEffects.FIRE_RESISTANCE, 200, 0, false, true));
        }

        player.onUpdateAbilities();
        player.inventoryMenu.broadcastChanges();

        player.level().playSound(
                null,
                player.getX(),
                player.getY(),
                player.getZ(),
                SoundEvents.ENDERMAN_TELEPORT,
                SoundSource.PLAYERS,
                0.85f,
                1.05f
        );

        playerList.broadcastAll(ClientboundPlayerInfoUpdatePacket.createPlayerInitializing(List.of(player)));
        playerList.broadcastSystemMessage(
                Component.translatable("multiplayer.player.joined", player.getDisplayName())
                        .withStyle(ChatFormatting.YELLOW),
                false
        );

        player.sendSystemMessage(
                Component.literal("DiscordGate: Welcome to the server!")
                        .withStyle(ChatFormatting.GREEN, ChatFormatting.BOLD)
        );
    }

    public static void sanitizeResumedPlayer(MinecraftServer server, ServerPlayer player) {
        player.setInvisible(false);
        player.setNoGravity(false);
        if (player.gameMode.getGameModeForPlayer() == GameType.ADVENTURE
                && server.getDefaultGameType() != GameType.ADVENTURE) {
            player.setGameMode(server.getDefaultGameType());
        }
        if (QuarantineChamberManager.isInQuarantineRegion(player.getX(), player.getZ())) {
            ServerLevel overworld = server.overworld();
            LevelData.RespawnData respawn = overworld.getRespawnData();
            Vec3 spawnPos = defaultSpawnVec(overworld);
            player.resetFallDistance();
            player.setDeltaMovement(Vec3.ZERO);
            player.teleportTo(overworld, spawnPos.x, spawnPos.y, spawnPos.z, Set.of(), respawn.yaw(), respawn.pitch(), true);
            player.resetFallDistance();
            player.setDeltaMovement(Vec3.ZERO);
        }
        player.onUpdateAbilities();
    }

    private static Vec3 defaultSpawnVec(ServerLevel overworld) {
        BlockPos pos = overworld.getRespawnData().pos();
        overworld.getChunkAt(pos);
        int safeY = overworld.getHeight(Heightmap.Types.MOTION_BLOCKING_NO_LEAVES, pos.getX(), pos.getZ());
        return new Vec3(pos.getX() + 0.5, Math.max(safeY, overworld.getMinY() + 1), pos.getZ() + 0.5);
    }
}
