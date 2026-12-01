package dev.discordgate.fabric.mixin;

import dev.discordgate.core.session.SessionManager;
import dev.discordgate.fabric.DiscordGateFabricMod;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.Entity;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(Entity.class)
public abstract class EntityMixin {
    @Inject(method = "broadcastToPlayer", at = @At("HEAD"), cancellable = true)
    private void discordgate$hideFrozenFromOthers(ServerPlayer viewer, CallbackInfoReturnable<Boolean> cir) {
        if ((Object) this instanceof ServerPlayer target && target != viewer) {
            SessionManager manager = DiscordGateFabricMod.sessionManager();
            if (manager != null && manager.isQuarantined(target.getUUID())) {
                cir.setReturnValue(false);
            }
        }
    }
}
