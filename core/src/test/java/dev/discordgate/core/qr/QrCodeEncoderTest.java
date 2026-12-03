package dev.discordgate.core.qr;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

class QrCodeEncoderTest {
    @Test
    void encodesDeterministicQrWithValidFinderTimingAndDarkModule() {
        QrCodeEncoder.QrMatrix qr = QrCodeEncoder.encode("https://gate.example.com/verify?session=12345");
        assertTrue(qr.version() >= 2 && qr.version() <= 6);
        int size = qr.size();
        assertEquals(17 + qr.version() * 4, size);

        // Top-left 7x7 finder outer ring + 3x3 solid center
        assertTrue(qr.modules()[0][0]);
        assertTrue(qr.modules()[0][6]);
        assertTrue(qr.modules()[6][0]);
        assertTrue(qr.modules()[3][3]);
        // Dark module invariant at (x = 8, y = size - 8)
        assertTrue(qr.modules()[size - 8][8]);

        // Deterministic output
        QrCodeEncoder.QrMatrix again = QrCodeEncoder.encode("https://gate.example.com/verify?session=12345");
        assertEquals(qr.size(), again.size());
        for (int y = 0; y < size; y++) {
            for (int x = 0; x < size; x++) {
                assertEquals(qr.modules()[y][x], again.modules()[y][x]);
            }
        }
    }

    @Test
    void rendersFull128x128MinecraftMapCanvasWithEmeraldShieldAndQrModules() {
        byte[] canvas = QrCodeEncoder.renderMinecraftMapTokens("https://discordgate.gg/verify?code=482915");
        assertEquals(128 * 128, canvas.length);

        int black = 0;
        int emerald = 0;
        int white = 0;
        for (byte b : canvas) {
            if (b == QrCodeEncoder.TOKEN_BLACK) black++;
            else if (b == QrCodeEncoder.TOKEN_EMERALD) emerald++;
            else if (b == QrCodeEncoder.TOKEN_WHITE) white++;
        }
        assertTrue(black > 500, "Expected dark QR modules + header text");
        assertTrue(emerald > 20, "Expected emerald shield crest & corner accents");
        assertTrue(white > 500, "Expected clean white QR quiet zone");
    }
}
