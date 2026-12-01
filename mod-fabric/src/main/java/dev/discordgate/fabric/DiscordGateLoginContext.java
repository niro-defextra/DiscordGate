package dev.discordgate.fabric;

/**
 * Tracks per-thread phase state across Minecraft's Login and Configuration packet listeners
 * without direct coupling between Mixin classes.
 */
public final class DiscordGateLoginContext {
    private static final ThreadLocal<Boolean> IN_CONFIG_FINISH = ThreadLocal.withInitial(() -> false);

    private DiscordGateLoginContext() {}

    public static void enterConfigFinish() {
        IN_CONFIG_FINISH.set(true);
    }

    public static void exitConfigFinish() {
        IN_CONFIG_FINISH.remove();
    }

    public static boolean isInConfigFinish() {
        return Boolean.TRUE.equals(IN_CONFIG_FINISH.get());
    }
}
