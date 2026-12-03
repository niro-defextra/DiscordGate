package dev.discordgate.core.ui;

import dev.discordgate.core.session.PlayerSession;

/**
 * Shared server-side Quarantine Sanctuary geometry, containment math, and UX message formatting
 * shared across Fabric, NeoForge, and Forge loaders.
 */
public final class SanctuaryLayoutSpec {
    public static final int ORIGIN_BASE_X = 1_000_000;
    public static final int ORIGIN_Z = 1_000_000;
    public static final int FLOOR_Y = 260;
    public static final int SIZE = 20;
    public static final int STRIDE = 64;
    public static final int CLEAR_HEIGHT = 12;

    public static final int PORTAL_MIN_DX = 8;
    public static final int PORTAL_MAX_DX = 11;
    public static final int PORTAL_Z_OFFSET = 4;

    public static final double SPAWN_DX = 10.0;
    public static final double SPAWN_DY = 1.0;
    public static final double SPAWN_DZ = 15.0;

    private SanctuaryLayoutSpec() {}

    public static int originXForSlot(int slot) {
        return ORIGIN_BASE_X + slot * STRIDE;
    }

    public static boolean contains(int originX, int floorY, int originZ, double x, double y, double z) {
        return x >= originX + 1.15 && x <= originX + SIZE - 1.15
                && y >= floorY + 0.5 && y <= floorY + 12.0
                && z >= originZ + 1.15 && z <= originZ + SIZE - 1.15;
    }

    public static boolean isInsidePortal(int originX, int floorY, int originZ, double x, double y, double z) {
        return x >= originX + 8.3 && x <= originX + 11.7
                && y >= floorY + 1.5 && y <= floorY + 7.0
                && z >= originZ + 3.4 && z <= originZ + 5.6;
    }

    public static boolean isInQuarantineRegion(double x, double z) {
        return x >= ORIGIN_BASE_X - 128.0 && Math.abs(z - ORIGIN_Z) <= 128.0;
    }

    public static double clampX(int originX, double x) {
        return Math.max(originX + 1.5, Math.min(originX + SIZE - 1.5, x));
    }

    public static double clampY(int floorY, double y) {
        return Math.max(floorY + 1.0, Math.min(floorY + 8.0, y));
    }

    public static double clampZ(int originZ, double z) {
        return Math.max(originZ + 1.5, Math.min(originZ + SIZE - 1.5, z));
    }

    public static String activeCode(PlayerSession session) {
        if (session == null) {
            return "";
        }
        String raw = session.isPendingApproval() ? session.matchCode() : session.registrationCode();
        return raw == null ? "" : raw;
    }

    public static String hologramWaitingSub(PlayerSession session) {
        String code = activeCode(session);
        if (session != null && session.isPendingApproval()) {
            return "Approve Login \u00b7 OTP: " + code;
        }
        return "Link Account \u00b7 Code: " + code;
    }

    public static String bossBarTitleText(PlayerSession session) {
        String code = activeCode(session);
        long rem = session.remainingSeconds();
        if (session.isPendingApproval()) {
            return "DiscordGate \u2014 Approve Login \u00b7 OTP: " + code + " (" + rem + "s)";
        }
        return "DiscordGate \u2014 Link Account \u00b7 Code: " + code + " (" + rem + "s)";
    }

    public static String persistentSubtitleText(PlayerSession session) {
        String code = activeCode(session);
        if (session.isPendingApproval()) {
            return "Scan QR Map or verify on Discord \u00b7 OTP: " + code;
        }
        return "Scan QR Map or verify via Discord \u00b7 Code: " + code;
    }

    public static String verifiedBossBarTitle() {
        return "DiscordGate \u2014 Verified! Walk through the Obsidian Portal";
    }

    public static String verifiedHologramText() {
        return "\u2714 VERIFIED \u2014 WALK THROUGH PORTAL";
    }
}
