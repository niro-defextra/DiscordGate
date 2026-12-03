package dev.discordgate.fabric.mixin;

import dev.discordgate.core.session.SessionManager;
import dev.discordgate.fabric.DiscordGateFabricMod;
import dev.discordgate.fabric.QuarantineChamberManager;
import net.minecraft.advancements.AdvancementHolder;
import net.minecraft.server.PlayerAdvancements;
import net.minecraft.server.level.ServerPlayer;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(PlayerAdvancements.class)
public abstract class PlayerAdvancementsMixin {
    @Shadow
    private ServerPlayer player;

    @Inject(method = "award", at = @At("HEAD"), cancellable = true)
    private void discordgate$blockAdvancementsWhileQuarantined(
            AdvancementHolder advancement,
            String criterionKey,
            CallbackInfoReturnable<Boolean> cir
    ) {
        if (this.player == null) {
            return;
        }
        SessionManager manager = DiscordGateFabricMod.sessionManager();
        if ((manager != null && manager.isQuarantined(this.player.getUUID()))
                || QuarantineChamberManager.isInQuarantineRegion(this.player.getX(), this.player.getZ())) {
            cir.setReturnValue(false);
        }
    }
}
