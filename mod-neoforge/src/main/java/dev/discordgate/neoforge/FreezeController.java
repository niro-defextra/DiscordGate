package dev.discordgate.neoforge;

import dev.discordgate.core.qr.QrCodeEncoder;
import dev.discordgate.core.session.PlayerSession;
import dev.discordgate.core.session.SessionManager;
import dev.discordgate.core.ui.SanctuaryLayoutSpec;
import java.net.URI;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import net.minecraft.ChatFormatting;
import net.minecraft.core.BlockPos;
import net.minecraft.core.component.DataComponents;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.network.chat.ClickEvent;
import net.minecraft.network.chat.Component;
import net.minecraft.network.protocol.game.ClientboundClearTitlesPacket;
import net.minecraft.network.protocol.game.ClientboundGameEventPacket;
import net.minecraft.network.protocol.game.ClientboundMapItemDataPacket;
import net.minecraft.network.protocol.game.ClientboundPlayerInfoRemovePacket;
import net.minecraft.network.protocol.game.ClientboundPlayerInfoUpdatePacket;
import net.minecraft.network.protocol.game.ClientboundSetHeldSlotPacket;
import net.minecraft.network.protocol.game.ClientboundSetSubtitleTextPacket;
import net.minecraft.network.protocol.game.ClientboundSetTimePacket;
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
import net.minecraft.world.clock.ClockNetworkState;
import net.minecraft.world.effect.MobEffectInstance;
import net.minecraft.world.effect.MobEffects;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.GameType;
import net.minecraft.world.level.levelgen.Heightmap;
import net.minecraft.world.level.material.MapColor;
import net.minecraft.world.level.saveddata.maps.MapId;
import net.minecraft.world.level.saveddata.maps.MapItemSavedData;
import net.minecraft.world.level.storage.LevelData;
import net.minecraft.world.level.storage.TagValueInput;
import net.minecraft.world.level.storage.ValueInput;
import net.minecraft.world.phys.Vec3;

/**
 * Applies and lifts the server-side quarantine sanctuary, forced nocturnal atmosphere,
 * in-hand QR verification map, staged portal opening, BossBar countdown, and visibility guards.
 */
public final class FreezeController {
    private static final ConcurrentHashMap<UUID, ServerBossEvent> BOSS_BARS = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<UUID, Integer> IGNITION_STAGE = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<UUID, QrMapState> QR_MAPS = new ConcurrentHashMap<>();

    private record QrMapState(MapId mapId, byte[] colors) {}

    private FreezeController() {}

    public static void applyFreeze(MinecraftServer server, ServerPlayer player, PlayerSession session) {
        QuarantineChamberManager.ChamberBounds chamber = QuarantineChamberManager.ensureChamber(
                server, player.getUUID(), SanctuaryLayoutSpec.hologramWaitingSub(session));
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

        sendQuarantineAtmosphere(server.overworld(), player);
        giveQrVerificationMap(player, chamber.slot(), session.verifyUrl());

        ClientboundPlayerInfoRemovePacket hideNewPlayer = new ClientboundPlayerInfoRemovePacket(List.of(player.getUUID()));
        for (ServerPlayer other : server.getPlayerList().getPlayers()) {
            if (other != player) {
                other.connection.send(hideNewPlayer);
            }
        }

        hideExistingFrozenPlayersFrom(server, player);
        attachBossBar(player, session);
        player.connection.send(new ClientboundClearTitlesPacket(true));
        sendActionBarReminder(player, session);
        sendVerificationPrompt(player, session);
    }

    private static void sendQuarantineAtmosphere(ServerLevel overworld, ServerPlayer player) {
        overworld.dimensionType().defaultClock().ifPresent(clock ->
                player.connection.send(new ClientboundSetTimePacket(
                        overworld.getGameTime(),
                        Map.of(clock, new ClockNetworkState(18_000L, 0.0f, 0.0f))
                )));
        player.connection.send(new ClientboundGameEventPacket(ClientboundGameEventPacket.STOP_RAINING, 0.0f));
        player.connection.send(new ClientboundGameEventPacket(ClientboundGameEventPacket.RAIN_LEVEL_CHANGE, 0.0f));
        player.connection.send(new ClientboundGameEventPacket(ClientboundGameEventPacket.THUNDER_LEVEL_CHANGE, 0.0f));
    }

    private static void restoreWorldAtmosphere(MinecraftServer server, ServerLevel targetLevel, ServerPlayer player) {
        player.connection.send(server.overworld().clockManager().createFullSyncPacket());
        if (targetLevel.isRaining()) {
            player.connection.send(new ClientboundGameEventPacket(ClientboundGameEventPacket.START_RAINING, 0.0f));
            player.connection.send(new ClientboundGameEventPacket(
                    ClientboundGameEventPacket.RAIN_LEVEL_CHANGE, targetLevel.getRainLevel(1.0f)));
            player.connection.send(new ClientboundGameEventPacket(
                    ClientboundGameEventPacket.THUNDER_LEVEL_CHANGE, targetLevel.getThunderLevel(1.0f)));
        }
    }

    private static void giveQrVerificationMap(ServerPlayer player, int slot, String verifyUrl) {
        if (verifyUrl == null || verifyUrl.isBlank()) {
            return;
        }
        try {
            byte[] tokens = QrCodeEncoder.renderMinecraftMapTokens(verifyUrl);
            byte[] paletteBytes = new byte[tokens.length];
            byte parchment = MapColor.SAND.getPackedId(MapColor.Brightness.NORMAL);
            byte black = MapColor.COLOR_BLACK.getPackedId(MapColor.Brightness.LOWEST);
            byte emerald = MapColor.EMERALD.getPackedId(MapColor.Brightness.HIGH);
            byte border = MapColor.DEEPSLATE.getPackedId(MapColor.Brightness.LOW);
            byte white = MapColor.SNOW.getPackedId(MapColor.Brightness.HIGH);

            for (int i = 0; i < tokens.length; i++) {
                paletteBytes[i] = switch (tokens[i]) {
                    case QrCodeEncoder.TOKEN_BLACK -> black;
                    case QrCodeEncoder.TOKEN_EMERALD -> emerald;
                    case QrCodeEncoder.TOKEN_BORDER -> border;
                    case QrCodeEncoder.TOKEN_WHITE -> white;
                    default -> parchment;
                };
            }

            MapId mapId = new MapId(900_000 + slot);
            QR_MAPS.put(player.getUUID(), new QrMapState(mapId, paletteBytes));

            player.getInventory().clearContent();
            ItemStack mapStack = new ItemStack(Items.FILLED_MAP);
            mapStack.set(DataComponents.MAP_ID, mapId);
            mapStack.set(
                    DataComponents.CUSTOM_NAME,
                    Component.literal("DiscordGate Verification QR").withStyle(ChatFormatting.GREEN, ChatFormatting.BOLD)
            );
            player.getInventory().setItem(0, mapStack);
            player.getInventory().setSelectedSlot(0);
            player.inventoryMenu.broadcastChanges();
            player.inventoryMenu.sendAllDataToRemote();
            player.connection.send(new ClientboundSetHeldSlotPacket(0));
            sendQrMapDataPacket(player, mapId, paletteBytes);
        } catch (IllegalArgumentException e) {
            DiscordGateNeoForgeMod.LOGGER.debug("Skipping in-hand QR map for {}: {}", player.getScoreboardName(), e.getMessage());
        }
    }

    private static void sendQrMapDataPacket(ServerPlayer player, MapId mapId, byte[] paletteBytes) {
        player.connection.send(new ClientboundMapItemDataPacket(
                mapId,
                (byte) 0,
                true,
                List.of(),
                new MapItemSavedData.MapPatch(0, 0, 128, 128, paletteBytes)
        ));
    }

    public static void hideExistingFrozenPlayersFrom(MinecraftServer server, ServerPlayer viewer) {
        SessionManager manager = DiscordGateNeoForgeMod.sessionManager();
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
        QuarantineChamberManager.animateChamber(player.level().getServer().overworld(), player.getUUID(), tickCounter, false);
        if (tickCounter % 20 == 0) {
            updateBossBarCountdown(player.getUUID(), session);
            sendActionBarReminder(player, session);
        }
        if (tickCounter % 60 == 0) {
            QrMapState qrState = QR_MAPS.get(player.getUUID());
            if (qrState != null) {
                player.connection.send(new ClientboundSetHeldSlotPacket(0));
                sendQrMapDataPacket(player, qrState.mapId(), qrState.colors());
            }
            sendQuarantineAtmosphere(player.level().getServer().overworld(), player);
        }
    }

    public static void onVerifiedInChamber(MinecraftServer server, PlayerSession session) {
        ServerPlayer player = server.getPlayerList().getPlayer(session.playerUuid());
        if (player == null) {
            session.setAwaitingPortalEntry(false);
            cleanupPlayerState(server, session.playerUuid());
            return;
        }

        QuarantineChamberManager.ensureChamber(server, player.getUUID(), "Verified");
        IGNITION_STAGE.put(player.getUUID(), 0);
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
            bar.setName(Component.literal(SanctuaryLayoutSpec.verifiedBossBarTitle())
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
        ServerLevel overworld = server.overworld();
        Integer stage = IGNITION_STAGE.get(player.getUUID());
        if (stage != null) {
            if (tickCounter % 2 == 0) {
                int rowDy = 2 + stage;
                QuarantineChamberManager.openPortalRow(overworld, player.getUUID(), rowDy);
                if (rowDy >= 6) {
                    IGNITION_STAGE.remove(player.getUUID());
                } else {
                    IGNITION_STAGE.put(player.getUUID(), stage + 1);
                }
            }
        }

        if (!IGNITION_STAGE.containsKey(player.getUUID()) && QuarantineChamberManager.isInsidePortal(player)) {
            completePortalEntry(server, player, session);
            return;
        }

        enforceChamberBounds(player);
        QuarantineChamberManager.animateChamber(overworld, player.getUUID(), tickCounter, true);
        if (tickCounter % 2 == 0) {
            QuarantineChamberManager.ChamberBounds bounds = QuarantineChamberManager.getBounds(player.getUUID());
            QuarantineChamberManager.spawnPortalParticles(overworld, bounds, 12);
        }
        if (tickCounter % 20 == 0) {
            sendPortalOpenActionBar(player);
        }
    }

    private static void sendPortalOpenTitle(ServerPlayer player) {
        player.connection.send(new ClientboundSetTitlesAnimationPacket(4, 28, 8));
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
        IGNITION_STAGE.remove(playerUuid);
        QR_MAPS.remove(playerUuid);
        ServerBossEvent bar = BOSS_BARS.remove(playerUuid);
        if (bar != null) {
            bar.removeAllPlayers();
            bar.setVisible(false);
        }
        QuarantineChamberManager.releaseChamber(server, playerUuid);
    }

    private static void attachBossBar(ServerPlayer player, PlayerSession session) {
        ServerBossEvent bar = BOSS_BARS.computeIfAbsent(
                player.getUUID(),
                id -> new ServerBossEvent(
                        UUID.randomUUID(),
                        bossBarTitle(session),
                        session.isPendingApproval() ? BossEvent.BossBarColor.YELLOW : BossEvent.BossBarColor.GREEN,
                        BossEvent.BossBarOverlay.PROGRESS
                )
        );
        bar.setName(bossBarTitle(session));
        bar.setProgress(session.remainingFraction());
        bar.setVisible(true);
        bar.addPlayer(player);
    }

    private static void updateBossBarCountdown(UUID playerUuid, PlayerSession session) {
        ServerBossEvent bar = BOSS_BARS.get(playerUuid);
        if (bar != null) {
            bar.setName(bossBarTitle(session));
            bar.setProgress(session.remainingFraction());
        }
    }

    private static Component bossBarTitle(PlayerSession session) {
        return Component.literal(SanctuaryLayoutSpec.bossBarTitleText(session)).withStyle(
                session.isPendingApproval() ? ChatFormatting.YELLOW : ChatFormatting.GREEN,
                ChatFormatting.BOLD
        );
    }

    private static void sendActionBarReminder(ServerPlayer player, PlayerSession session) {
        String code = SanctuaryLayoutSpec.activeCode(session);
        player.sendSystemMessage(
                Component.literal("DiscordGate ")
                        .withStyle(ChatFormatting.GREEN, ChatFormatting.BOLD)
                        .append(Component.literal("\u00b7 Code: ").withStyle(ChatFormatting.GRAY))
                        .append(Component.literal(code).withStyle(ChatFormatting.AQUA, ChatFormatting.BOLD))
                        .append(Component.literal(" \u00b7 Scan QR Map or click chat link").withStyle(ChatFormatting.WHITE)),
                true
        );
    }

    public static void sendVerificationPrompt(ServerPlayer player, PlayerSession session) {
        player.sendSystemMessage(Component.literal("========================================").withStyle(ChatFormatting.GOLD));
        if (session.isPendingApproval()) {
            player.sendSystemMessage(
                    Component.literal("DiscordGate Login Approval Required").withStyle(ChatFormatting.YELLOW, ChatFormatting.BOLD));
            player.sendSystemMessage(
                    Component.literal("Approve via your in-hand QR Map or web match code: ")
                            .withStyle(ChatFormatting.WHITE)
                            .append(Component.literal(session.matchCode()).withStyle(ChatFormatting.AQUA, ChatFormatting.BOLD)));
        } else {
            player.sendSystemMessage(
                    Component.literal("DiscordGate Verification Required").withStyle(ChatFormatting.YELLOW, ChatFormatting.BOLD));
            player.sendSystemMessage(
                    Component.literal("Scan the QR Map in your hand or click below to link Discord.").withStyle(ChatFormatting.GRAY));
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
        } else {
            SessionManager manager = DiscordGateNeoForgeMod.sessionManager();
            if (manager != null) {
                manager.onDisconnect(session.playerUuid());
            }
        }
    }

    public static void completePortalEntry(MinecraftServer server, ServerPlayer player, PlayerSession session) {
        session.setAwaitingPortalEntry(false);
        cleanupPlayerState(server, session.playerUuid());

        player.connection.send(new ClientboundClearTitlesPacket(true));
        player.sendSystemMessage(Component.empty(), true);
        // Clear ephemeral QR Verification Map before loading real saved data (or spawning fresh)
        player.getInventory().clearContent();
        player.setInvisible(false);
        player.setNoGravity(false);
        player.resetFallDistance();
        player.setDeltaMovement(Vec3.ZERO);

        PlayerList playerList = server.getPlayerList();
        Optional<CompoundTag> savedData = playerList.loadPlayerData(player.nameAndId());
        ServerLevel finalLevel = server.overworld();
        if (savedData.isPresent()) {
            ValueInput input = TagValueInput.create(
                    ProblemReporter.DISCARDING,
                    server.registryAccess(),
                    savedData.get()
            );
            ServerPlayer.SavedPosition savedPos = input.read(ServerPlayer.SavedPosition.MAP_CODEC)
                    .orElse(ServerPlayer.SavedPosition.EMPTY);

            player.load(input);
            stripQrMaps(player);
            player.loadAndSpawnEnderPearls(input);
            player.loadAndSpawnParentVehicle(input);

            GameType loadedMode = player.gameMode.getGameModeForPlayer();
            if (loadedMode == GameType.ADVENTURE && server.getDefaultGameType() != GameType.ADVENTURE) {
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

            finalLevel = targetLevel;
            targetLevel.getChunkAt(BlockPos.containing(destPos.x, destPos.y, destPos.z));
            player.resetFallDistance();
            player.setDeltaMovement(Vec3.ZERO);
            player.setNoGravity(false);
            player.teleportTo(targetLevel, destPos.x, destPos.y, destPos.z, Set.of(), yaw, pitch, true);
        } else {
            ServerLevel overworld = server.overworld();
            LevelData.RespawnData respawn = overworld.getRespawnData();
            Vec3 spawnPos = defaultSpawnVec(overworld);
            player.setGameMode(server.getDefaultGameType());
            player.resetFallDistance();
            player.setDeltaMovement(Vec3.ZERO);
            player.setNoGravity(false);
            player.teleportTo(overworld, spawnPos.x, spawnPos.y, spawnPos.z, Set.of(), respawn.yaw(), respawn.pitch(), true);
        }

        restoreWorldAtmosphere(server, finalLevel, player);
        player.resetFallDistance();
        player.setDeltaMovement(Vec3.ZERO);

        // Brief cinematic dark-fade transition when stepping out of the Obsidian Portal
        player.addEffect(new MobEffectInstance(MobEffects.BLINDNESS, 24, 0, true, false));

        SessionManager manager = DiscordGateNeoForgeMod.sessionManager();
        if (manager != null && manager.isReturnEffectsEnabled()) {
            player.addEffect(new MobEffectInstance(MobEffects.SLOW_FALLING, 200, 0, false, true));
            player.addEffect(new MobEffectInstance(MobEffects.RESISTANCE, 200, 4, false, true));
            player.addEffect(new MobEffectInstance(MobEffects.FIRE_RESISTANCE, 200, 0, false, true));
        }

        player.onUpdateAbilities();
        player.inventoryMenu.broadcastChanges();
        player.inventoryMenu.sendAllDataToRemote();
        player.connection.send(new ClientboundSetHeldSlotPacket(player.getInventory().getSelectedSlot()));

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
        stripQrMaps(player);
        restoreWorldAtmosphere(server, player.level(), player);
        player.inventoryMenu.broadcastChanges();
        player.inventoryMenu.sendAllDataToRemote();
        player.onUpdateAbilities();
    }

    private static void stripQrMaps(ServerPlayer player) {
        var inv = player.getInventory();
        for (int i = 0; i < inv.getContainerSize(); i++) {
            ItemStack stack = inv.getItem(i);
            if (stack.is(Items.FILLED_MAP)) {
                MapId id = stack.get(DataComponents.MAP_ID);
                if (id != null && id.id() >= 900_000) {
                    inv.setItem(i, ItemStack.EMPTY);
                }
            }
        }
    }

    private static Vec3 defaultSpawnVec(ServerLevel overworld) {
        BlockPos pos = overworld.getRespawnData().pos();
        overworld.getChunkAt(pos);
        int safeY = overworld.getHeight(Heightmap.Types.MOTION_BLOCKING_NO_LEAVES, pos.getX(), pos.getZ());
        return new Vec3(pos.getX() + 0.5, Math.max(safeY, overworld.getMinY() + 1), pos.getZ() + 0.5);
    }
}
