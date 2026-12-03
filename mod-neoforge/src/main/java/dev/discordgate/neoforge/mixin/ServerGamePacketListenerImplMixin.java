package dev.discordgate.neoforge.mixin;

import dev.discordgate.core.session.SessionManager;
import dev.discordgate.neoforge.DiscordGateNeoForgeMod;
import dev.discordgate.neoforge.FreezeController;
import net.minecraft.network.protocol.game.ClientboundSetHeldSlotPacket;
import net.minecraft.network.protocol.game.ServerboundChatCommandPacket;
import net.minecraft.network.protocol.game.ServerboundChatCommandSignedPacket;
import net.minecraft.network.protocol.game.ServerboundChatPacket;
import net.minecraft.network.protocol.game.ServerboundContainerButtonClickPacket;
import net.minecraft.network.protocol.game.ServerboundContainerClickPacket;
import net.minecraft.network.protocol.game.ServerboundInteractPacket;
import net.minecraft.network.protocol.game.ServerboundMovePlayerPacket;
import net.minecraft.network.protocol.game.ServerboundMoveVehiclePacket;
import net.minecraft.network.protocol.game.ServerboundPickItemFromBlockPacket;
import net.minecraft.network.protocol.game.ServerboundPickItemFromEntityPacket;
import net.minecraft.network.protocol.game.ServerboundPlayerAbilitiesPacket;
import net.minecraft.network.protocol.game.ServerboundPlayerActionPacket;
import net.minecraft.network.protocol.game.ServerboundPlayerInputPacket;
import net.minecraft.network.protocol.game.ServerboundSetCarriedItemPacket;
import net.minecraft.network.protocol.game.ServerboundUseItemOnPacket;
import net.minecraft.network.protocol.game.ServerboundUseItemPacket;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.network.ServerGamePacketListenerImpl;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(ServerGamePacketListenerImpl.class)
public abstract class ServerGamePacketListenerImplMixin {
    @Shadow
    public ServerPlayer player;

    @Unique
    private boolean discordgate$isQuarantined() {
        SessionManager manager = DiscordGateNeoForgeMod.sessionManager();
        return manager != null && manager.isQuarantined(this.player.getUUID());
    }

    @Unique
    private void discordgate$remindVerification() {
        SessionManager manager = DiscordGateNeoForgeMod.sessionManager();
        if (manager != null) {
            manager.getSession(this.player.getUUID())
                    .ifPresent(session -> FreezeController.sendVerificationPrompt(this.player, session));
        }
    }

    @Inject(method = "handleMovePlayer", at = @At("TAIL"))
    private void discordgate$enforceChamberMove(ServerboundMovePlayerPacket packet, CallbackInfo ci) {
        if (discordgate$isQuarantined()) {
            FreezeController.enforceChamberBounds(this.player);
        }
    }

    @Inject(method = "handleMoveVehicle", at = @At("HEAD"), cancellable = true)
    private void discordgate$blockVehicleMove(ServerboundMoveVehiclePacket packet, CallbackInfo ci) {
        if (discordgate$isQuarantined()) {
            ci.cancel();
        }
    }

    @Inject(method = "handlePlayerAction", at = @At("HEAD"), cancellable = true)
    private void discordgate$blockPlayerAction(ServerboundPlayerActionPacket packet, CallbackInfo ci) {
        if (discordgate$isQuarantined()) {
            this.player.containerMenu.sendAllDataToRemote();
            ci.cancel();
        }
    }

    @Inject(method = "handleUseItemOn", at = @At("HEAD"), cancellable = true)
    private void discordgate$blockUseItemOn(ServerboundUseItemOnPacket packet, CallbackInfo ci) {
        if (discordgate$isQuarantined()) {
            ci.cancel();
        }
    }

    @Inject(method = "handleUseItem", at = @At("HEAD"), cancellable = true)
    private void discordgate$blockUseItem(ServerboundUseItemPacket packet, CallbackInfo ci) {
        if (discordgate$isQuarantined()) {
            ci.cancel();
        }
    }

    @Inject(method = "handleInteract", at = @At("HEAD"), cancellable = true)
    private void discordgate$blockInteract(ServerboundInteractPacket packet, CallbackInfo ci) {
        if (discordgate$isQuarantined()) {
            ci.cancel();
        }
    }

    @Inject(method = "handleContainerClick", at = @At("HEAD"), cancellable = true)
    private void discordgate$blockContainerClick(ServerboundContainerClickPacket packet, CallbackInfo ci) {
        if (discordgate$isQuarantined()) {
            this.player.containerMenu.sendAllDataToRemote();
            ci.cancel();
        }
    }

    @Inject(method = "handleContainerButtonClick", at = @At("HEAD"), cancellable = true)
    private void discordgate$blockContainerButton(ServerboundContainerButtonClickPacket packet, CallbackInfo ci) {
        if (discordgate$isQuarantined()) {
            ci.cancel();
        }
    }

    @Inject(method = "handleSetCarriedItem", at = @At("HEAD"), cancellable = true)
    private void discordgate$blockCarriedItem(ServerboundSetCarriedItemPacket packet, CallbackInfo ci) {
        if (discordgate$isQuarantined()) {
            this.player.connection.send(new ClientboundSetHeldSlotPacket(0));
            ci.cancel();
        }
    }

    @Inject(method = "handlePlayerAbilities", at = @At("HEAD"), cancellable = true)
    private void discordgate$blockAbilities(ServerboundPlayerAbilitiesPacket packet, CallbackInfo ci) {
        if (discordgate$isQuarantined()) {
            ci.cancel();
        }
    }

    @Inject(method = "handlePlayerInput", at = @At("HEAD"), cancellable = true)
    private void discordgate$blockPlayerInput(ServerboundPlayerInputPacket packet, CallbackInfo ci) {
        if (discordgate$isQuarantined()) {
            ci.cancel();
        }
    }

    @Inject(method = "handlePickItemFromBlock", at = @At("HEAD"), cancellable = true)
    private void discordgate$blockPickBlock(ServerboundPickItemFromBlockPacket packet, CallbackInfo ci) {
        if (discordgate$isQuarantined()) {
            ci.cancel();
        }
    }

    @Inject(method = "handlePickItemFromEntity", at = @At("HEAD"), cancellable = true)
    private void discordgate$blockPickEntity(ServerboundPickItemFromEntityPacket packet, CallbackInfo ci) {
        if (discordgate$isQuarantined()) {
            ci.cancel();
        }
    }

    @Inject(method = "handleChat", at = @At("HEAD"), cancellable = true)
    private void discordgate$blockChat(ServerboundChatPacket packet, CallbackInfo ci) {
        if (discordgate$isQuarantined()) {
            discordgate$remindVerification();
            ci.cancel();
        }
    }

    @Inject(method = "handleChatCommand", at = @At("HEAD"), cancellable = true)
    private void discordgate$blockUnsignedCommand(ServerboundChatCommandPacket packet, CallbackInfo ci) {
        if (discordgate$isQuarantined()) {
            discordgate$remindVerification();
            ci.cancel();
        }
    }

    @Inject(method = "handleSignedChatCommand", at = @At("HEAD"), cancellable = true)
    private void discordgate$blockSignedCommand(ServerboundChatCommandSignedPacket packet, CallbackInfo ci) {
        if (discordgate$isQuarantined()) {
            discordgate$remindVerification();
            ci.cancel();
        }
    }
}
