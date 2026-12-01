package dev.discordgate.neoforge.mixin;

import com.mojang.authlib.GameProfile;
import dev.discordgate.core.session.SessionManager;
import dev.discordgate.neoforge.DiscordGateLoginContext;
import dev.discordgate.neoforge.DiscordGateNeoForgeMod;
import net.minecraft.network.DisconnectionDetails;
import net.minecraft.network.protocol.configuration.ServerboundFinishConfigurationPacket;
import net.minecraft.server.network.ServerConfigurationPacketListenerImpl;
import org.spongepowered.asm.mixin.Final;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(ServerConfigurationPacketListenerImpl.class)
public abstract class ServerConfigurationPacketListenerImplMixin {
    @Shadow
    @Final
    private GameProfile gameProfile;

    @Inject(method = "handleConfigurationFinished", at = @At("HEAD"))
    private void discordgate$enterConfigFinish(ServerboundFinishConfigurationPacket packet, CallbackInfo ci) {
        DiscordGateLoginContext.enterConfigFinish();
    }

    @Inject(method = "handleConfigurationFinished", at = @At("RETURN"))
    private void discordgate$exitConfigFinish(ServerboundFinishConfigurationPacket packet, CallbackInfo ci) {
        DiscordGateLoginContext.exitConfigFinish();
    }

    @Inject(method = "onDisconnect", at = @At("HEAD"))
    private void discordgate$cleanupOnConfigDisconnect(DisconnectionDetails details, CallbackInfo ci) {
        SessionManager manager = DiscordGateNeoForgeMod.sessionManager();
        if (manager != null && this.gameProfile != null) {
            manager.onDisconnect(this.gameProfile.id());
        }
    }
}
