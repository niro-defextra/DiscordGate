package dev.discordgate.core.ui;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.discordgate.core.session.PlayerSession;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class SanctuaryLayoutSpecTest {
    @Test
    void enforcesChamberPortalAndRegionBoundsConsistently() {
        int ox = SanctuaryLayoutSpec.originXForSlot(2);
        int fy = SanctuaryLayoutSpec.FLOOR_Y;
        int oz = SanctuaryLayoutSpec.ORIGIN_Z;

        assertTrue(SanctuaryLayoutSpec.contains(ox, fy, oz, ox + SanctuaryLayoutSpec.SPAWN_DX, fy + 1.0, oz + SanctuaryLayoutSpec.SPAWN_DZ));
        assertFalse(SanctuaryLayoutSpec.contains(ox, fy, oz, ox + 0.5, fy + 1.0, oz + 10.0));
        assertTrue(SanctuaryLayoutSpec.isInsidePortal(ox, fy, oz, ox + 10.0, fy + 2.0, oz + 4.5));
        assertFalse(SanctuaryLayoutSpec.isInsidePortal(ox, fy, oz, ox + 10.0, fy + 2.0, oz + 14.0));
        assertTrue(SanctuaryLayoutSpec.isInQuarantineRegion(ox + 10.0, oz + 10.0));
        assertFalse(SanctuaryLayoutSpec.isInQuarantineRegion(0.0, 0.0));

        assertEquals(ox + 1.5, SanctuaryLayoutSpec.clampX(ox, ox - 5.0));
    }

    @Test
    void formatsUnifiedPromptsAcrossLoaders() {
        PlayerSession pending = new PlayerSession(
                UUID.randomUUID(), "srv-1", UUID.randomUUID(), "Alex",
                PlayerSession.State.FROZEN_PENDING_APPROVAL, null, "482915",
                "https://gate.example.com/verify", Instant.now().plusSeconds(90).toString()
        );
        assertEquals("482915", SanctuaryLayoutSpec.activeCode(pending));
        assertTrue(SanctuaryLayoutSpec.bossBarTitleText(pending).contains("OTP: 482915"));
        assertTrue(SanctuaryLayoutSpec.hologramWaitingSub(pending).contains("482915"));
    }
}
