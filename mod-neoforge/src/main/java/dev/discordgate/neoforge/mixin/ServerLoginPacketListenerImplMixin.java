package dev.discordgate.neoforge.mixin;

import com.mojang.authlib.GameProfile;
import dev.discordgate.core.session.SessionManager;
import dev.discordgate.neoforge.DiscordGateNeoForgeMod;
import net.minecraft.network.DisconnectionDetails;
import net.minecraft.server.network.ServerLoginPacketListenerImpl;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(ServerLoginPacketListenerImpl.class)
public abstract class ServerLoginPacketListenerImplMixin {
    @Shadow
    private GameProfile authenticatedProfile;

    @Inject(method = "onDisconnect", at = @At("HEAD"))
    private void discordgate$cleanupOnLoginDisconnect(DisconnectionDetails details, CallbackInfo ci) {
        SessionManager manager = DiscordGateNeoForgeMod.sessionManager();
        if (manager != null && this.authenticatedProfile != null) {
            manager.onDisconnect(this.authenticatedProfile.id());
        }
    }
}
