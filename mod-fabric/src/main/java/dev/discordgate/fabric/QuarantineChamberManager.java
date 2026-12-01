package dev.discordgate.fabric;

import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.atomic.AtomicInteger;
import net.minecraft.core.BlockPos;
import net.minecraft.core.particles.ParticleTypes;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.state.BlockState;

/**
 * Builds and manages an isolated 20x20 deepslate-and-obsidian sky sanctuary per frozen player
 * far outside normal gameplay space so players can safely move around in Adventure mode while unverified.
 */
public final class QuarantineChamberManager {
    private static final int ORIGIN_BASE_X = 1_000_000;
    private static final int ORIGIN_Z = 1_000_000;
    private static final int FLOOR_Y = 260;
    private static final int SIZE = 20;
    private static final int STRIDE = 64;
    private static final int CLEAR_HEIGHT = 8;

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
            double spawnZ
    ) {
        public boolean contains(double x, double y, double z) {
            return x >= originX + 0.65 && x <= originX + SIZE - 0.65
                    && y >= floorY + 0.5 && y <= floorY + 12.0
                    && z >= originZ + 0.65 && z <= originZ + SIZE - 0.65;
        }
    }

    private QuarantineChamberManager() {}

    public static ChamberBounds ensureChamber(MinecraftServer server, UUID playerUuid) {
        ChamberBounds existing = ACTIVE.get(playerUuid);
        if (existing != null) {
            return existing;
        }

        Integer recycled = FREE_SLOTS.poll();
        int slot = recycled != null ? recycled : NEXT_SLOT.getAndIncrement();
        int ox = ORIGIN_BASE_X + slot * STRIDE;
        ChamberBounds bounds = new ChamberBounds(
                slot,
                ox,
                FLOOR_Y,
                ORIGIN_Z,
                ox + 10.0,
                FLOOR_Y + 1.0,
                ORIGIN_Z + 14.5
        );
        ACTIVE.put(playerUuid, bounds);
        buildStructure(server.overworld(), bounds);
        return bounds;
    }

    public static ChamberBounds getBounds(UUID playerUuid) {
        return ACTIVE.get(playerUuid);
    }

    public static boolean isInQuarantineRegion(double x, double z) {
        return x >= ORIGIN_BASE_X - 256 && z >= ORIGIN_Z - 256;
    }

    public static void openPortalArchway(ServerLevel level, UUID playerUuid) {
        ChamberBounds b = ACTIVE.get(playerUuid);
        if (b == null || level == null) {
            return;
        }
        BlockPos.MutableBlockPos pos = new BlockPos.MutableBlockPos();
        BlockState air = Blocks.AIR.defaultBlockState();
        int ox = b.originX();
        int fy = b.floorY();
        int oz = b.originZ();
        for (int dy = 1; dy <= 5; dy++) {
            for (int dx = 8; dx <= 11; dx++) {
                pos.set(ox + dx, fy + dy, oz + 4);
                level.setBlock(pos, air, Block.UPDATE_CLIENTS);
            }
        }
        spawnPortalParticles(level, b, 32);
    }

    public static void spawnPortalParticles(ServerLevel level, ChamberBounds b, int count) {
        if (level == null || b == null) {
            return;
        }
        double cx = b.originX() + 10.0;
        double cy = b.floorY() + 3.0;
        double cz = b.originZ() + 4.5;
        level.sendParticles(ParticleTypes.PORTAL, cx, cy, cz, count, 1.35, 1.45, 0.25, 0.18);
        level.sendParticles(ParticleTypes.END_ROD, cx, cy, cz, Math.max(2, count / 4), 1.25, 1.35, 0.2, 0.02);
        level.sendParticles(ParticleTypes.HAPPY_VILLAGER, cx, cy, cz, Math.max(2, count / 4), 1.35, 1.35, 0.25, 0.02);
    }

    public static boolean isInsidePortal(ServerPlayer player) {
        ChamberBounds b = ACTIVE.get(player.getUUID());
        if (b == null || player.level() != player.level().getServer().overworld()) {
            return false;
        }
        double x = player.getX();
        double y = player.getY();
        double z = player.getZ();
        return x >= b.originX() + 7.6 && x <= b.originX() + 12.4
                && y >= b.floorY() + 0.5 && y <= b.floorY() + 6.0
                && z >= b.originZ() + 3.2 && z <= b.originZ() + 5.1;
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
            clearStructure(server.overworld(), bounds);
        }
        FREE_SLOTS.offer(bounds.slot());
    }

    private static void buildStructure(ServerLevel level, ChamberBounds b) {
        BlockPos.MutableBlockPos pos = new BlockPos.MutableBlockPos();
        int ox = b.originX();
        int fy = b.floorY();
        int oz = b.originZ();

        // Clear chamber interior air space first
        BlockState air = Blocks.AIR.defaultBlockState();
        for (int dx = 0; dx < SIZE; dx++) {
            for (int dz = 0; dz < SIZE; dz++) {
                for (int dy = 1; dy <= CLEAR_HEIGHT; dy++) {
                    pos.set(ox + dx, fy + dy, oz + dz);
                    level.setBlock(pos, air, Block.UPDATE_CLIENTS);
                }
            }
        }

        // 20x20 Deepslate, Crying Obsidian & Sea Lantern courtyard floor
        for (int dx = 0; dx < SIZE; dx++) {
            for (int dz = 0; dz < SIZE; dz++) {
                boolean outerRim = dx == 0 || dx == SIZE - 1 || dz == 0 || dz == SIZE - 1;
                boolean innerRing = (dx >= 4 && dx <= 15 && dz >= 4 && dz <= 15)
                        && (dx == 4 || dx == 15 || dz == 4 || dz == 15);
                boolean cornerLamp = (dx == 1 || dx == SIZE - 2) && (dz == 1 || dz == SIZE - 2);
                boolean centerSeal = dx >= 9 && dx <= 10 && dz >= 9 && dz <= 10;

                BlockState block;
                if (cornerLamp) {
                    block = Blocks.SEA_LANTERN.defaultBlockState();
                } else if (centerSeal) {
                    block = Blocks.EMERALD_BLOCK.defaultBlockState();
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

        // Invisible barrier perimeter walls (y = fy+1 .. fy+4) so players stay safely inside
        BlockState barrier = Blocks.BARRIER.defaultBlockState();
        for (int dy = 1; dy <= 4; dy++) {
            for (int i = 0; i < SIZE; i++) {
                level.setBlock(pos.set(ox + i, fy + dy, oz), barrier, Block.UPDATE_CLIENTS);
                level.setBlock(pos.set(ox + i, fy + dy, oz + SIZE - 1), barrier, Block.UPDATE_CLIENTS);
                level.setBlock(pos.set(ox, fy + dy, oz + i), barrier, Block.UPDATE_CLIENTS);
                level.setBlock(pos.set(ox + SIZE - 1, fy + dy, oz + i), barrier, Block.UPDATE_CLIENTS);
            }
        }

        // Corner sanctuary pillars topped with lanterns
        int[][] corners = {{2, 2}, {17, 2}, {2, 17}, {17, 17}};
        for (int[] c : corners) {
            for (int dy = 1; dy <= 3; dy++) {
                level.setBlock(pos.set(ox + c[0], fy + dy, oz + c[1]), Blocks.DEEPSLATE_BRICKS.defaultBlockState(), Block.UPDATE_CLIENTS);
            }
            level.setBlock(pos.set(ox + c[0], fy + 4, oz + c[1]), Blocks.LANTERN.defaultBlockState(), Block.UPDATE_CLIENTS);
        }

        // Monumental Obsidian & Emerald Gate Archway on North side (z = 4, x = 7..12)
        BlockState obsidian = Blocks.OBSIDIAN.defaultBlockState();
        BlockState limeGlass = Blocks.STAINED_GLASS_PANE.lime().defaultBlockState();
        BlockState greenGlass = Blocks.STAINED_GLASS_PANE.green().defaultBlockState();
        for (int dy = 1; dy <= 6; dy++) {
            for (int dx = 7; dx <= 12; dx++) {
                boolean frame = dy == 6 || dx == 7 || dx == 12;
                pos.set(ox + dx, fy + dy, oz + 4);
                if (frame) {
                    level.setBlock(pos, obsidian, Block.UPDATE_CLIENTS);
                } else {
                    level.setBlock(pos, ((dx + dy) % 2 == 0) ? limeGlass : greenGlass, Block.UPDATE_CLIENTS);
                }
            }
        }

        // Flanking Soul Lantern pedestals next to the Gate
        int[] flanks = {5, 14};
        for (int fx : flanks) {
            level.setBlock(pos.set(ox + fx, fy + 1, oz + 4), Blocks.CHISELED_POLISHED_BLACKSTONE.defaultBlockState(), Block.UPDATE_CLIENTS);
            level.setBlock(pos.set(ox + fx, fy + 2, oz + 4), Blocks.DEEPSLATE_BRICK_WALL.defaultBlockState(), Block.UPDATE_CLIENTS);
            level.setBlock(pos.set(ox + fx, fy + 3, oz + 4), Blocks.SOUL_LANTERN.defaultBlockState(), Block.UPDATE_CLIENTS);
        }
    }

    private static void clearStructure(ServerLevel level, ChamberBounds b) {
        BlockPos.MutableBlockPos pos = new BlockPos.MutableBlockPos();
        BlockState air = Blocks.AIR.defaultBlockState();
        for (int dx = 0; dx < SIZE; dx++) {
            for (int dz = 0; dz < SIZE; dz++) {
                for (int dy = 0; dy <= CLEAR_HEIGHT; dy++) {
                    pos.set(b.originX() + dx, b.floorY() + dy, b.originZ() + dz);
                    level.setBlock(pos, air, Block.UPDATE_CLIENTS);
                }
            }
        }
    }
}
