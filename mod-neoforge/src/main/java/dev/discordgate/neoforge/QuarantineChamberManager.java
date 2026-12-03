package dev.discordgate.neoforge;

import com.mojang.math.Transformation;
import dev.discordgate.core.ui.SanctuaryLayoutSpec;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.atomic.AtomicInteger;
import net.minecraft.ChatFormatting;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.particles.ParticleTypes;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.nbt.NbtOps;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.ComponentSerialization;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.sounds.SoundEvents;
import net.minecraft.sounds.SoundSource;
import net.minecraft.util.ProblemReporter;
import net.minecraft.world.entity.Display;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.EntityTypes;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.LanternBlock;
import net.minecraft.world.level.block.StairBlock;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.storage.TagValueInput;
import net.minecraft.world.phys.AABB;
import org.joml.Quaternionf;
import org.joml.Vector3f;

/**
 * Builds and manages an isolated 20x20 deepslate-and-obsidian sky sanctuary per frozen player
 * with twin emerald Beacons, parapet walls, hanging soul lanterns, distant floating ruins,
 * dual-helix portal vortex particles, and interpolated floating Display holograms.
 */
public final class QuarantineChamberManager {
    private static final int FLOOR_Y = SanctuaryLayoutSpec.FLOOR_Y;
    private static final int ORIGIN_Z = SanctuaryLayoutSpec.ORIGIN_Z;
    private static final int SIZE = SanctuaryLayoutSpec.SIZE;
    private static final int CLEAR_HEIGHT = SanctuaryLayoutSpec.CLEAR_HEIGHT;

    private static final AtomicInteger NEXT_SLOT = new AtomicInteger(0);
    private static final ConcurrentLinkedQueue<Integer> FREE_SLOTS = new ConcurrentLinkedQueue<>();
    private static final ConcurrentHashMap<UUID, ChamberBounds> ACTIVE = new ConcurrentHashMap<>();

    public record ChamberBounds(
            int slot,
            int originX,
            int floorY,
            int originZ,
            double spawnX,
            double spawnY,
            double spawnZ,
            UUID textDisplayUuid,
            UUID itemDisplayUuid
    ) {
        public boolean contains(double x, double y, double z) {
            return SanctuaryLayoutSpec.contains(originX, floorY, originZ, x, y, z);
        }
    }

    private QuarantineChamberManager() {}

    public static ChamberBounds ensureChamber(MinecraftServer server, UUID playerUuid, String displaySub) {
        ChamberBounds existing = ACTIVE.get(playerUuid);
        if (existing != null) {
            return existing;
        }

        Integer recycled = FREE_SLOTS.poll();
        int slot = recycled != null ? recycled : NEXT_SLOT.getAndIncrement();
        int ox = SanctuaryLayoutSpec.originXForSlot(slot);
        ServerLevel level = server.overworld();

        prewarmSanctuaryChunks(level, ox, ORIGIN_Z);

        UUID textId = spawnTextDisplay(level, ox + 10.0, FLOOR_Y + 9.4, ORIGIN_Z + 4.5, waitingText(displaySub));
        UUID itemId = spawnEmeraldCrest(level, ox + 10.0, FLOOR_Y + 8.15, ORIGIN_Z + 4.5);

        ChamberBounds bounds = new ChamberBounds(
                slot,
                ox,
                FLOOR_Y,
                ORIGIN_Z,
                ox + SanctuaryLayoutSpec.SPAWN_DX,
                FLOOR_Y + SanctuaryLayoutSpec.SPAWN_DY,
                ORIGIN_Z + SanctuaryLayoutSpec.SPAWN_DZ,
                textId,
                itemId
        );
        ACTIVE.put(playerUuid, bounds);
        buildStructure(level, bounds);
        purgeNonSanctuaryEntities(level, bounds);
        return bounds;
    }

    private static void prewarmSanctuaryChunks(ServerLevel level, int ox, int oz) {
        int minChunkX = Math.floorDiv(ox - 16, 16);
        int maxChunkX = Math.floorDiv(ox + SIZE + 24, 16);
        int minChunkZ = Math.floorDiv(oz - 24, 16);
        int maxChunkZ = Math.floorDiv(oz + SIZE + 8, 16);
        for (int cx = minChunkX; cx <= maxChunkX; cx++) {
            for (int cz = minChunkZ; cz <= maxChunkZ; cz++) {
                level.getChunk(cx, cz);
            }
        }
    }

    private static void purgeNonSanctuaryEntities(ServerLevel level, ChamberBounds b) {
        AABB box = new AABB(
                b.originX() - 4.0, b.floorY() - 3.0, b.originZ() - 4.0,
                b.originX() + SIZE + 4.0, b.floorY() + CLEAR_HEIGHT + 6.0, b.originZ() + SIZE + 4.0
        );
        List<Entity> strays = level.getEntities((Entity) null, box,
                e -> !(e instanceof ServerPlayer) && !(e instanceof Display));
        for (Entity stray : strays) {
            stray.discard();
        }
    }

    private static Component waitingText(String sub) {
        return Component.literal("DiscordGate\n")
                .withStyle(ChatFormatting.GREEN, ChatFormatting.BOLD)
                .append(Component.literal(sub == null ? "Verification Required" : sub)
                        .withStyle(ChatFormatting.YELLOW));
    }

    private static Component verifiedText() {
        return Component.literal("DiscordGate\n")
                .withStyle(ChatFormatting.GREEN, ChatFormatting.BOLD)
                .append(Component.literal(SanctuaryLayoutSpec.verifiedHologramText())
                        .withStyle(ChatFormatting.AQUA, ChatFormatting.BOLD));
    }

    private static UUID spawnTextDisplay(ServerLevel level, double x, double y, double z, Component text) {
        Display.TextDisplay display = new Display.TextDisplay(EntityTypes.TEXT_DISPLAY, level);
        applyTextDisplayTag(level, display, text);
        display.setPos(x, y, z);
        level.addFreshEntity(display);
        return display.getUUID();
    }

    private static void applyTextDisplayTag(ServerLevel level, Display.TextDisplay display, Component text) {
        CompoundTag tag = new CompoundTag();
        ComponentSerialization.CODEC
                .encodeStart(level.registryAccess().createSerializationContext(NbtOps.INSTANCE), text)
                .result()
                .ifPresent(nbt -> tag.put("text", nbt));
        tag.putString("billboard", "center");
        tag.putInt("line_width", 280);
        tag.putInt("background", 0xA80C0E14);
        tag.putBoolean("shadow", true);
        tag.putByte("text_opacity", (byte) -1);
        CompoundTag bright = new CompoundTag();
        bright.putInt("block", 15);
        bright.putInt("sky", 15);
        tag.put("brightness", bright);
        display.load(TagValueInput.create(ProblemReporter.DISCARDING, level.registryAccess(), tag));
    }

    private static UUID spawnEmeraldCrest(ServerLevel level, double x, double y, double z) {
        Display.ItemDisplay display = new Display.ItemDisplay(EntityTypes.ITEM_DISPLAY, level);
        applyEmeraldCrestTag(level, display, 1.0f, 0);
        display.getSlot(0).set(new ItemStack(Items.EMERALD));
        display.setPos(x, y, z);
        level.addFreshEntity(display);
        return display.getUUID();
    }

    private static void applyEmeraldCrestTag(ServerLevel level, Display.ItemDisplay display, float scale, int interpTicks) {
        CompoundTag tag = new CompoundTag();
        tag.putString("billboard", "vertical");
        CompoundTag bright = new CompoundTag();
        bright.putInt("block", 15);
        bright.putInt("sky", 15);
        tag.put("brightness", bright);
        if (interpTicks > 0) {
            tag.putInt("start_interpolation", 0);
            tag.putInt("interpolation_duration", interpTicks);
        }
        Transformation xform = new Transformation(
                new Vector3f(0.0f, 0.0f, 0.0f),
                new Quaternionf(),
                new Vector3f(scale, scale, scale),
                new Quaternionf()
        );
        Transformation.EXTENDED_CODEC
                .encodeStart(NbtOps.INSTANCE, xform)
                .result()
                .ifPresent(nbt -> tag.put("transformation", nbt));
        display.load(TagValueInput.create(ProblemReporter.DISCARDING, level.registryAccess(), tag));
    }

    private static void scaleEmeraldCrest(ServerLevel level, UUID playerUuid, float scale) {
        ChamberBounds b = ACTIVE.get(playerUuid);
        if (b == null || b.itemDisplayUuid() == null || level == null) {
            return;
        }
        Entity entity = level.getEntity(b.itemDisplayUuid());
        if (entity instanceof Display.ItemDisplay id) {
            double x = id.getX();
            double y = id.getY();
            double z = id.getZ();
            float rot = id.getYRot();
            applyEmeraldCrestTag(level, id, scale, 12);
            id.getSlot(0).set(new ItemStack(Items.EMERALD));
            id.setPos(x, y, z);
            id.setYRot(rot);
        }
    }

    public static void updateTextDisplay(ServerLevel level, UUID playerUuid, Component text) {
        ChamberBounds b = ACTIVE.get(playerUuid);
        if (b == null || b.textDisplayUuid() == null || level == null) {
            return;
        }
        Entity entity = level.getEntity(b.textDisplayUuid());
        if (entity instanceof Display.TextDisplay td) {
            double x = td.getX();
            double y = td.getY();
            double z = td.getZ();
            applyTextDisplayTag(level, td, text);
            td.setPos(x, y, z);
        }
    }

    public static void animateChamber(ServerLevel level, UUID playerUuid, long tickCounter, boolean verified) {
        ChamberBounds b = ACTIVE.get(playerUuid);
        if (b == null || level == null) {
            return;
        }
        if (b.itemDisplayUuid() != null) {
            Entity item = level.getEntity(b.itemDisplayUuid());
            if (item instanceof Display.ItemDisplay id) {
                double bob = Math.sin(tickCounter * 0.11) * 0.14;
                id.setPos(b.originX() + 10.0, b.floorY() + 8.2 + bob, b.originZ() + 4.5);
                id.setYRot((tickCounter * (verified ? 9.0f : 5.5f)) % 360.0f);
            }
        }
        if (verified && tickCounter % 2 == 0) {
            // Dual-helix emerald + star vortex spiraling up inside the Obsidian Portal
            double angle = tickCounter * 0.35;
            double progress = (tickCounter % 36) / 36.0;
            double cy = b.floorY() + 2.0 + progress * 4.4;
            double r = 1.15;
            double cx = b.originX() + 10.0;
            double cz = b.originZ() + 4.5;
            level.sendParticles(ParticleTypes.END_ROD,
                    cx + Math.cos(angle) * r, cy, cz + Math.sin(angle) * 0.35, 1, 0.0, 0.0, 0.0, 0.0);
            level.sendParticles(ParticleTypes.HAPPY_VILLAGER,
                    cx - Math.cos(angle) * r, cy, cz - Math.sin(angle) * 0.35, 1, 0.0, 0.0, 0.0, 0.0);
        }
        if (verified && tickCounter % 6 == 0) {
            // Directional emerald runway pulse guiding the player forward into the portal
            double stepZ = b.originZ() + 14.0 - ((tickCounter / 6) % 8);
            level.sendParticles(ParticleTypes.HAPPY_VILLAGER,
                    b.originX() + 10.0, b.floorY() + 1.15, stepZ,
                    4, 0.55, 0.05, 0.15, 0.02);
        }
        if (tickCounter % 5 == 0) {
            level.sendParticles(
                    ParticleTypes.SOUL_FIRE_FLAME,
                    b.originX() + 6.5, b.floorY() + 4.1, b.originZ() + 4.5,
                    1, 0.08, 0.12, 0.08, 0.01
            );
            level.sendParticles(
                    ParticleTypes.SOUL_FIRE_FLAME,
                    b.originX() + 13.5, b.floorY() + 4.1, b.originZ() + 4.5,
                    1, 0.08, 0.12, 0.08, 0.01
            );
            level.sendParticles(
                    verified ? ParticleTypes.HAPPY_VILLAGER : ParticleTypes.ENCHANT,
                    b.originX() + 10.0, b.floorY() + 1.4, b.originZ() + 10.0,
                    2, 3.2, 0.4, 3.2, 0.02
            );
        }
        if (tickCounter % 40 == 0) {
            purgeNonSanctuaryEntities(level, b);
        }
    }

    public static ChamberBounds getBounds(UUID playerUuid) {
        return ACTIVE.get(playerUuid);
    }

    public static boolean isInQuarantineRegion(double x, double z) {
        return SanctuaryLayoutSpec.isInQuarantineRegion(x, z);
    }

    public static void openPortalRow(ServerLevel level, UUID playerUuid, int dyOffset) {
        ChamberBounds b = ACTIVE.get(playerUuid);
        if (b == null || level == null) {
            return;
        }
        int targetDy = Math.max(2, Math.min(6, dyOffset));
        BlockPos.MutableBlockPos pos = new BlockPos.MutableBlockPos();
        BlockState air = Blocks.AIR.defaultBlockState();
        int ox = b.originX();
        int fy = b.floorY();
        int oz = b.originZ();
        for (int dx = 8; dx <= 11; dx++) {
            pos.set(ox + dx, fy + targetDy, oz + 4);
            level.setBlock(pos, air, Block.UPDATE_CLIENTS);
        }
        double cx = ox + 10.0;
        double cy = fy + targetDy + 0.5;
        double cz = oz + 4.5;
        level.sendParticles(ParticleTypes.END_ROD, cx, cy, cz, 12, 1.3, 0.25, 0.2, 0.04);
        level.sendParticles(ParticleTypes.HAPPY_VILLAGER, cx, cy, cz, 10, 1.3, 0.25, 0.2, 0.03);
        level.playSound(
                null,
                cx, cy, cz,
                SoundEvents.AMETHYST_BLOCK_CHIME,
                SoundSource.PLAYERS,
                0.85f,
                0.85f + (targetDy - 2) * 0.14f
        );

        if (targetDy == 6) {
            activateVerifiedVisuals(level, b, playerUuid);
        }
    }

    private static void activateVerifiedVisuals(ServerLevel level, ChamberBounds b, UUID playerUuid) {
        BlockPos.MutableBlockPos pos = new BlockPos.MutableBlockPos();
        BlockState froglight = Blocks.VERDANT_FROGLIGHT.defaultBlockState();
        int ox = b.originX();
        int fy = b.floorY();
        int oz = b.originZ();
        for (int dz = 7; dz <= 14; dz++) {
            for (int dx = 9; dx <= 10; dx++) {
                pos.set(ox + dx, fy, oz + dz);
                level.setBlock(pos, froglight, Block.UPDATE_CLIENTS);
            }
        }
        scaleEmeraldCrest(level, playerUuid, 1.45f);
        updateTextDisplay(level, playerUuid, verifiedText());
        spawnPortalParticles(level, b, 30);
        level.playSound(
                null,
                ox + 10.0, fy + 3.0, oz + 4.5,
                SoundEvents.BEACON_ACTIVATE,
                SoundSource.PLAYERS,
                0.8f,
                1.15f
        );
    }

    public static void spawnPortalParticles(ServerLevel level, ChamberBounds b, int count) {
        if (level == null || b == null) {
            return;
        }
        double cx = b.originX() + 10.0;
        double cy = b.floorY() + 4.0;
        double cz = b.originZ() + 4.5;
        level.sendParticles(ParticleTypes.PORTAL, cx, cy, cz, count, 1.35, 1.55, 0.25, 0.18);
        level.sendParticles(ParticleTypes.END_ROD, cx, cy, cz, Math.max(2, count / 4), 1.25, 1.4, 0.2, 0.02);
        level.sendParticles(ParticleTypes.HAPPY_VILLAGER, cx, cy, cz, Math.max(2, count / 4), 1.35, 1.4, 0.25, 0.02);
    }

    public static boolean isInsidePortal(ServerPlayer player) {
        ChamberBounds b = ACTIVE.get(player.getUUID());
        if (b == null || player.level() != player.level().getServer().overworld()) {
            return false;
        }
        return SanctuaryLayoutSpec.isInsidePortal(
                b.originX(), b.floorY(), b.originZ(),
                player.getX(), player.getY(), player.getZ()
        );
    }

    public static void enforceBounds(ServerPlayer player) {
        ChamberBounds bounds = ACTIVE.get(player.getUUID());
        if (bounds == null) {
            return;
        }
        if (player.level() != player.level().getServer().overworld()
                || !bounds.contains(player.getX(), player.getY(), player.getZ())) {
            player.teleportTo(
                    player.level().getServer().overworld(),
                    bounds.spawnX(),
                    bounds.spawnY(),
                    bounds.spawnZ(),
                    java.util.Set.of(),
                    180.0f,
                    -4.0f,
                    true
            );
        }
    }

    public static void releaseChamber(MinecraftServer server, UUID playerUuid) {
        ChamberBounds bounds = ACTIVE.remove(playerUuid);
        if (bounds == null) {
            return;
        }
        if (server != null) {
            ServerLevel level = server.overworld();
            discardEntity(level, bounds.textDisplayUuid());
            discardEntity(level, bounds.itemDisplayUuid());
            clearStructure(level, bounds);
        }
        FREE_SLOTS.offer(bounds.slot());
    }

    private static void discardEntity(ServerLevel level, UUID id) {
        if (level != null && id != null) {
            Entity e = level.getEntity(id);
            if (e != null) {
                e.discard();
            }
        }
    }

    private static void buildStructure(ServerLevel level, ChamberBounds b) {
        BlockPos.MutableBlockPos pos = new BlockPos.MutableBlockPos();
        int ox = b.originX();
        int fy = b.floorY();
        int oz = b.originZ();

        BlockState air = Blocks.AIR.defaultBlockState();
        for (int dx = 0; dx < SIZE; dx++) {
            for (int dz = 0; dz < SIZE; dz++) {
                for (int dy = 1; dy <= CLEAR_HEIGHT; dy++) {
                    pos.set(ox + dx, fy + dy, oz + dz);
                    level.setBlock(pos, air, Block.UPDATE_CLIENTS);
                }
            }
        }

        // 20x20 Deepslate, Gilded Blackstone, Crying Obsidian & Sea Lantern courtyard floor
        for (int dx = 0; dx < SIZE; dx++) {
            for (int dz = 0; dz < SIZE; dz++) {
                boolean outerRim = dx == 0 || dx == SIZE - 1 || dz == 0 || dz == SIZE - 1;
                boolean innerRing = (dx >= 4 && dx <= 15 && dz >= 4 && dz <= 15)
                        && (dx == 4 || dx == 15 || dz == 4 || dz == 15);
                boolean gildedCorner = (dx == 1 || dx == SIZE - 2) && (dz == 17 || dz == 18);
                boolean centerPath = dx >= 9 && dx <= 10 && dz >= 7 && dz <= 14;

                BlockState block;
                if (gildedCorner) {
                    block = Blocks.GILDED_BLACKSTONE.defaultBlockState();
                } else if (centerPath) {
                    block = (dz % 2 == 0)
                            ? Blocks.SEA_LANTERN.defaultBlockState()
                            : Blocks.POLISHED_DEEPSLATE.defaultBlockState();
                } else if (innerRing) {
                    block = Blocks.CRYING_OBSIDIAN.defaultBlockState();
                } else if (outerRim) {
                    block = Blocks.POLISHED_DEEPSLATE.defaultBlockState();
                } else {
                    block = ((dx + dz) % 2 == 0)
                            ? Blocks.DEEPSLATE_TILES.defaultBlockState()
                            : Blocks.POLISHED_DEEPSLATE.defaultBlockState();
                }
                pos.set(ox + dx, fy, oz + dz);
                level.setBlock(pos, block, Block.UPDATE_CLIENTS);
            }
        }

        // Twin Emerald Beacons on the two North corners (2, 2) and (17, 2) with 3x3 Iron bases underneath
        int[][] beaconCoords = {{2, 2}, {17, 2}};
        BlockState ironBase = Blocks.IRON_BLOCK.defaultBlockState();
        BlockState beaconBlock = Blocks.BEACON.defaultBlockState();
        BlockState limeTint = Blocks.STAINED_GLASS.lime().defaultBlockState();
        for (int[] bc : beaconCoords) {
            for (int bx = -1; bx <= 1; bx++) {
                for (int bz = -1; bz <= 1; bz++) {
                    level.setBlock(pos.set(ox + bc[0] + bx, fy - 1, oz + bc[1] + bz), ironBase, Block.UPDATE_CLIENTS);
                }
            }
            level.setBlock(pos.set(ox + bc[0], fy, oz + bc[1]), beaconBlock, Block.UPDATE_CLIENTS);
            level.setBlock(pos.set(ox + bc[0], fy + 1, oz + bc[1]), limeTint, Block.UPDATE_CLIENTS);
        }

        // Stepped Deepslate Brick Parapet Walls (dy = 1) + Invisible Barrier above (dy = 2..5)
        BlockState wall = Blocks.DEEPSLATE_BRICK_WALL.defaultBlockState();
        BlockState slab = Blocks.DEEPSLATE_TILE_SLAB.defaultBlockState();
        BlockState gilded = Blocks.GILDED_BLACKSTONE.defaultBlockState();
        BlockState barrier = Blocks.BARRIER.defaultBlockState();
        for (int i = 0; i < SIZE; i++) {
            boolean towerNode = (i % 4 == 0);
            BlockState rimState = towerNode ? gilded : (i % 2 == 0 ? wall : slab);
            level.setBlock(pos.set(ox + i, fy + 1, oz), rimState, Block.UPDATE_CLIENTS);
            level.setBlock(pos.set(ox + i, fy + 1, oz + SIZE - 1), rimState, Block.UPDATE_CLIENTS);
            level.setBlock(pos.set(ox, fy + 1, oz + i), rimState, Block.UPDATE_CLIENTS);
            level.setBlock(pos.set(ox + SIZE - 1, fy + 1, oz + i), rimState, Block.UPDATE_CLIENTS);
        }
        for (int dy = 2; dy <= 5; dy++) {
            for (int i = 0; i < SIZE; i++) {
                level.setBlock(pos.set(ox + i, fy + dy, oz), barrier, Block.UPDATE_CLIENTS);
                level.setBlock(pos.set(ox + i, fy + dy, oz + SIZE - 1), barrier, Block.UPDATE_CLIENTS);
                level.setBlock(pos.set(ox, fy + dy, oz + i), barrier, Block.UPDATE_CLIENTS);
                level.setBlock(pos.set(ox + SIZE - 1, fy + dy, oz + i), barrier, Block.UPDATE_CLIENTS);
            }
        }

        // South corner sanctuary towers topped with warm lanterns (North corners hold Beacons)
        int[][] southCorners = {{2, 17}, {17, 17}};
        for (int[] c : southCorners) {
            for (int dy = 1; dy <= 3; dy++) {
                level.setBlock(pos.set(ox + c[0], fy + dy, oz + c[1]),
                        dy == 1 ? gilded : Blocks.DEEPSLATE_BRICKS.defaultBlockState(), Block.UPDATE_CLIENTS);
            }
            level.setBlock(pos.set(ox + c[0], fy + 4, oz + c[1]), Blocks.LANTERN.defaultBlockState(), Block.UPDATE_CLIENTS);
        }

        // Raised Deepslate Altar Dais in front of the Gate
        BlockState stairsNorth = Blocks.POLISHED_DEEPSLATE_STAIRS.defaultBlockState()
                .setValue(StairBlock.FACING, Direction.NORTH);
        BlockState polished = Blocks.POLISHED_DEEPSLATE.defaultBlockState();
        BlockState crying = Blocks.CRYING_OBSIDIAN.defaultBlockState();
        for (int dx = 6; dx <= 13; dx++) {
            level.setBlock(pos.set(ox + dx, fy + 1, oz + 6), stairsNorth, Block.UPDATE_CLIENTS);
            for (int dz = 4; dz <= 5; dz++) {
                boolean centerThreshold = (dx >= 8 && dx <= 11);
                level.setBlock(pos.set(ox + dx, fy + 1, oz + dz), centerThreshold ? crying : polished, Block.UPDATE_CLIENTS);
            }
        }

        // Monumental Obsidian Gate Archway on North dais (z = 4, x = 7..12, y = fy+2 .. fy+7)
        BlockState obsidian = Blocks.OBSIDIAN.defaultBlockState();
        BlockState limeGlass = Blocks.STAINED_GLASS_PANE.lime().defaultBlockState();
        BlockState greenGlass = Blocks.STAINED_GLASS_PANE.green().defaultBlockState();
        for (int dy = 2; dy <= 7; dy++) {
            for (int dx = 7; dx <= 12; dx++) {
                boolean frame = dy == 7 || dx == 7 || dx == 12;
                boolean frameCorner = (dy == 7 || dy == 2) && (dx == 7 || dx == 12);
                pos.set(ox + dx, fy + dy, oz + 4);
                if (frame) {
                    level.setBlock(pos, frameCorner ? crying : obsidian, Block.UPDATE_CLIENTS);
                } else {
                    level.setBlock(pos, ((dx + dy) % 2 == 0) ? limeGlass : greenGlass, Block.UPDATE_CLIENTS);
                }
            }
        }

        // Flanking Deepslate Pillars with Gilded bases, Iron Chains & Hanging Soul Lanterns
        BlockState bricks = Blocks.DEEPSLATE_BRICKS.defaultBlockState();
        BlockState chain = Blocks.IRON_CHAIN.defaultBlockState();
        BlockState hangingSoul = Blocks.SOUL_LANTERN.defaultBlockState().setValue(LanternBlock.HANGING, true);
        int[][] pillarSpecs = {{5, 6}, {14, 13}};
        for (int[] spec : pillarSpecs) {
            int px = spec[0];
            int hangX = spec[1];
            level.setBlock(pos.set(ox + px, fy + 1, oz + 4), gilded, Block.UPDATE_CLIENTS);
            for (int dy = 2; dy <= 6; dy++) {
                level.setBlock(pos.set(ox + px, fy + dy, oz + 4), bricks, Block.UPDATE_CLIENTS);
            }
            level.setBlock(pos.set(ox + hangX, fy + 6, oz + 4), bricks, Block.UPDATE_CLIENTS);
            level.setBlock(pos.set(ox + hangX, fy + 5, oz + 4), chain, Block.UPDATE_CLIENTS);
            level.setBlock(pos.set(ox + hangX, fy + 4, oz + 4), hangingSoul, Block.UPDATE_CLIENTS);
        }

        // Two distant decorative floating ruin islands outside the barrier in the starry sky
        buildFloatingRuinIsland(level, ox - 5, fy + 2, oz - 16);
        buildFloatingRuinIsland(level, ox + 22, fy + 5, oz - 18);
    }

    private static void buildFloatingRuinIsland(ServerLevel level, int cx, int cy, int cz) {
        BlockPos.MutableBlockPos pos = new BlockPos.MutableBlockPos();
        BlockState base = Blocks.DEEPSLATE_BRICKS.defaultBlockState();
        BlockState cracked = Blocks.CRACKED_DEEPSLATE_BRICKS.defaultBlockState();
        for (int dx = -2; dx <= 2; dx++) {
            for (int dz = -2; dz <= 2; dz++) {
                if (Math.abs(dx) + Math.abs(dz) <= 3) {
                    level.setBlock(pos.set(cx + dx, cy, cz + dz), ((dx + dz) % 2 == 0) ? base : cracked, Block.UPDATE_CLIENTS);
                }
                if (Math.abs(dx) <= 1 && Math.abs(dz) <= 1) {
                    level.setBlock(pos.set(cx + dx, cy - 1, cz + dz), base, Block.UPDATE_CLIENTS);
                }
            }
        }
        level.setBlock(pos.set(cx, cy - 2, cz), base, Block.UPDATE_CLIENTS);
        level.setBlock(pos.set(cx - 1, cy + 1, cz), base, Block.UPDATE_CLIENTS);
        level.setBlock(pos.set(cx - 1, cy + 2, cz), base, Block.UPDATE_CLIENTS);
        level.setBlock(pos.set(cx + 1, cy + 1, cz - 1), cracked, Block.UPDATE_CLIENTS);
        level.setBlock(pos.set(cx, cy + 1, cz + 1), Blocks.LANTERN.defaultBlockState(), Block.UPDATE_CLIENTS);
    }

    private static void clearStructure(ServerLevel level, ChamberBounds b) {
        BlockPos.MutableBlockPos pos = new BlockPos.MutableBlockPos();
        BlockState air = Blocks.AIR.defaultBlockState();
        for (int dx = 0; dx < SIZE; dx++) {
            for (int dz = 0; dz < SIZE; dz++) {
                for (int dy = -1; dy <= CLEAR_HEIGHT; dy++) {
                    pos.set(b.originX() + dx, b.floorY() + dy, b.originZ() + dz);
                    level.setBlock(pos, air, Block.UPDATE_CLIENTS);
                }
            }
        }
        clearFloatingRuinIsland(level, b.originX() - 5, b.floorY() + 2, b.originZ() - 16);
        clearFloatingRuinIsland(level, b.originX() + 22, b.floorY() + 5, b.originZ() - 18);
    }

    private static void clearFloatingRuinIsland(ServerLevel level, int cx, int cy, int cz) {
        BlockPos.MutableBlockPos pos = new BlockPos.MutableBlockPos();
        BlockState air = Blocks.AIR.defaultBlockState();
        for (int dx = -2; dx <= 2; dx++) {
            for (int dz = -2; dz <= 2; dz++) {
                for (int dy = -2; dy <= 3; dy++) {
                    level.setBlock(pos.set(cx + dx, cy + dy, cz + dz), air, Block.UPDATE_CLIENTS);
                }
            }
        }
    }
}
