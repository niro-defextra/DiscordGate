package dev.discordgate.fabric.mixin;

import dev.discordgate.core.config.ModConfig;
import dev.discordgate.core.session.SessionManager;
import dev.discordgate.fabric.DiscordGateFabricMod;
import dev.discordgate.fabric.DiscordGateLoginContext;
import dev.discordgate.fabric.QuarantineChamberManager;
import java.net.InetSocketAddress;
import java.net.SocketAddress;
import java.util.Optional;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.network.Connection;
import net.minecraft.network.chat.Component;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.network.CommonListenerCookie;
import net.minecraft.server.players.NameAndId;
import net.minecraft.server.players.PlayerList;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(PlayerList.class)
public abstract class PlayerListMixin {
    @Unique
    private static final ThreadLocal<Boolean> DISCORDGATE_SUPPRESS_JOIN_MSG = ThreadLocal.withInitial(() -> false);

    @Inject(method = "canPlayerLogin", at = @At("RETURN"), cancellable = true)
    private void discordgate$checkAdmission(
            SocketAddress address,
            NameAndId nameAndId,
            CallbackInfoReturnable<Component> cir
    ) {
        SessionManager manager = DiscordGateFabricMod.sessionManager();
        ModConfig config = DiscordGateFabricMod.config();
        if (manager == null || config == null) {
            return;
        }

        if (cir.getReturnValue() != null) {
            if (DiscordGateLoginContext.isInConfigFinish()) {
                manager.onDisconnect(nameAndId.id());
            }
            return;
        }

        // Minecraft 26.x calls canPlayerLogin once in Login and again in handleConfigurationFinished.
        if (DiscordGateLoginContext.isInConfigFinish()) {
            if (manager.getSession(nameAndId.id()).isEmpty() && config.failClosedOnBackendError()) {
                cir.setReturnValue(Component.literal("DiscordGate login session is no longer active. Please reconnect."));
            }
            return;
        }

        Optional<String> duplicateReason = manager.checkLoginRejectionReason(nameAndId.name());
        if (duplicateReason.isPresent()) {
            cir.setReturnValue(Component.literal(duplicateReason.get()));
            return;
        }

        if (!config.isConfigured()) {
            if (config.failClosedOnBackendError()) {
                cir.setReturnValue(Component.literal("DiscordGate is not configured on this server."));
            }
            return;
        }

        String playerIp = extractIp(address);
        try {
            manager.prepareJoin(nameAndId.id(), nameAndId.name(), playerIp);
        } catch (SessionManager.LoginRejectedException e) {
            cir.setReturnValue(Component.literal(e.getMessage()));
        } catch (SessionManager.BackendUnavailableException e) {
            DiscordGateFabricMod.LOGGER.error("Rejecting login for {} because backend is unreachable: {}",
                    nameAndId.name(), e.getMessage());
            if (config.failClosedOnBackendError()) {
                cir.setReturnValue(Component.literal("DiscordGate authentication service is unreachable. Please try again later."));
            }
        }
    }

    @Inject(method = "loadPlayerData", at = @At("HEAD"), cancellable = true)
    private void discordgate$skipLoadWhileFrozen(
            NameAndId nameAndId,
            CallbackInfoReturnable<Optional<CompoundTag>> cir
    ) {
        SessionManager manager = DiscordGateFabricMod.sessionManager();
        if (manager != null && manager.isQuarantined(nameAndId.id())) {
            cir.setReturnValue(Optional.empty());
        }
    }

    @Inject(method = "save", at = @At("HEAD"), cancellable = true)
    private void discordgate$skipSaveWhileFrozen(ServerPlayer player, CallbackInfo ci) {
        SessionManager manager = DiscordGateFabricMod.sessionManager();
        if ((manager != null && manager.isQuarantined(player.getUUID()))
                || QuarantineChamberManager.isInQuarantineRegion(player.getX(), player.getZ())) {
            ci.cancel();
        }
    }

    @Inject(method = "placeNewPlayer", at = @At("HEAD"))
    private void discordgate$beginPlacePlayer(
            Connection connection,
            ServerPlayer player,
            CommonListenerCookie cookie,
            CallbackInfo ci
    ) {
        SessionManager manager = DiscordGateFabricMod.sessionManager();
        DISCORDGATE_SUPPRESS_JOIN_MSG.set(manager != null && manager.isQuarantined(player.getUUID()));
    }

    @Inject(method = "placeNewPlayer", at = @At("RETURN"))
    private void discordgate$endPlacePlayer(
            Connection connection,
            ServerPlayer player,
            CommonListenerCookie cookie,
            CallbackInfo ci
    ) {
        DISCORDGATE_SUPPRESS_JOIN_MSG.remove();
    }

    @Inject(
            method = "broadcastSystemMessage(Lnet/minecraft/network/chat/Component;Z)V",
            at = @At("HEAD"),
            cancellable = true
    )
    private void discordgate$suppressFrozenJoinMessage(Component message, boolean overlay, CallbackInfo ci) {
        if (Boolean.TRUE.equals(DISCORDGATE_SUPPRESS_JOIN_MSG.get())) {
            ci.cancel();
        }
    }

    @Unique
    private static String extractIp(SocketAddress address) {
        if (address instanceof InetSocketAddress inet && inet.getAddress() != null) {
            return inet.getAddress().getHostAddress();
        }
        return address != null ? address.toString() : "unknown";
    }
}
