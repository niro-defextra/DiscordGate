package dev.discordgate.core.qr;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/**
 * Pure-Java ISO/IEC 18004 Byte-mode QR Code encoder (Versions 1..10, Error Correction Level M)
 * plus 128x128 vanilla Minecraft map canvas renderer with an emerald DiscordGate crest.
 */
public final class QrCodeEncoder {
    public static final byte TOKEN_PARCHMENT = 0;
    public static final byte TOKEN_BLACK = 1;
    public static final byte TOKEN_EMERALD = 2;
    public static final byte TOKEN_BORDER = 3;
    public static final byte TOKEN_WHITE = 4;

    private static final int ECC_LEVEL_M_FORMAT_BITS = 0; // 00 = Level M in ISO 18004 format table

    // Version 1..10 Level M parameters: {dataCodewords, eccPerBlock, numBlocksGroup1, dataPerBlockG1, numBlocksG2, dataPerBlockG2}
    private static final int[][] VERSION_M_PARAMS = {
            null,
            {16, 10, 1, 16, 0, 0},   // V1 (21x21)
            {28, 16, 1, 28, 0, 0},   // V2 (25x25)
            {44, 26, 1, 44, 0, 0},   // V3 (29x29)
            {64, 18, 2, 32, 0, 0},   // V4 (33x33)
            {86, 24, 2, 43, 0, 0},   // V5 (37x37)
            {108, 16, 4, 27, 0, 0},  // V6 (41x41)
            {124, 18, 4, 31, 0, 0},  // V7 (45x45)
            {154, 22, 2, 38, 2, 39}, // V8 (49x49)
            {182, 22, 3, 36, 2, 37}, // V9 (53x53)
            {216, 26, 4, 43, 1, 44}  // V10 (57x57)
    };

    private static final int[][] ALIGNMENT_POSITIONS = {
            null,
            {},
            {6, 18},
            {6, 22},
            {6, 26},
            {6, 30},
            {6, 34},
            {6, 22, 38},
            {6, 24, 42},
            {6, 26, 46},
            {6, 28, 50}
    };

    private static final int[] EXP_TABLE = new int[512];
    private static final int[] LOG_TABLE = new int[256];

    static {
        int x = 1;
        for (int i = 0; i < 255; i++) {
            EXP_TABLE[i] = x;
            EXP_TABLE[i + 255] = x;
            LOG_TABLE[x] = i;
            x <<= 1;
            if ((x & 0x100) != 0) {
                x ^= 0x11D;
            }
        }
    }

    private QrCodeEncoder() {}

    public record QrMatrix(int version, int size, boolean[][] modules) {}

    /**
     * Encodes arbitrary UTF-8 text into a deterministic QR matrix (Level M, Versions 1..10).
     */
    public static QrMatrix encode(String text) {
        if (text == null) {
            text = "";
        }
        byte[] rawBytes = text.getBytes(StandardCharsets.UTF_8);
        int version = pickVersion(rawBytes.length);
        int size = 17 + version * 4;
        int[] params = VERSION_M_PARAMS[version];
        int dataCapacityBytes = params[0];

        byte[] dataCodewords = encodeByteStream(rawBytes, version, dataCapacityBytes);
        byte[] finalStream = buildInterleavedStream(dataCodewords, params);

        boolean[][] modules = new boolean[size][size];
        boolean[][] isFunction = new boolean[size][size];

        drawFunctionPatterns(version, size, modules, isFunction);
        drawCodewords(size, modules, isFunction, finalStream);

        int bestMask = 0;
        int lowestPenalty = Integer.MAX_VALUE;
        for (int mask = 0; mask < 8; mask++) {
            applyMask(size, modules, isFunction, mask);
            drawFormatBits(size, modules, isFunction, mask);
            int penalty = computePenalty(size, modules);
            if (penalty < lowestPenalty) {
                lowestPenalty = penalty;
                bestMask = mask;
            }
            applyMask(size, modules, isFunction, mask); // undo
        }

        applyMask(size, modules, isFunction, bestMask);
        drawFormatBits(size, modules, isFunction, bestMask);
        return new QrMatrix(version, size, modules);
    }

    /**
     * Renders a crisp 128x128 vanilla Minecraft map palette grid containing:
     * - Dark stone-and-emerald parchment border
     * - Pixel header "SCAN TO VERIFY" + emerald shield emblem
     * - Crisp centered integer-scaled QR code with white quiet zone
     */
    public static byte[] renderMinecraftMapTokens(String verifyUrl) {
        byte[] canvas = new byte[128 * 128];
        Arrays.fill(canvas, TOKEN_PARCHMENT);

        // Outer border & subtle emerald corner accents
        for (int y = 0; y < 128; y++) {
            for (int x = 0; x < 128; x++) {
                if (x < 3 || x >= 125 || y < 3 || y >= 125) {
                    canvas[y * 128 + x] = TOKEN_BORDER;
                } else if ((x == 4 || x == 123) && (y < 14 || y >= 114)
                        || (y == 4 || y == 123) && (x < 14 || x >= 114)) {
                    canvas[y * 128 + x] = TOKEN_EMERALD;
                }
            }
        }

        // Top banner: Shield icon + "SCAN TO VERIFY"
        drawShield(canvas, 9, 7);
        drawPixelText(canvas, 22, 8, "SCAN TO VERIFY", TOKEN_BLACK);

        QrMatrix qr = encode(verifyUrl);
        int maxQrArea = 96;
        int scale = Math.max(1, maxQrArea / (qr.size() + 4));
        int qrPixelSize = qr.size() * scale;
        int quietPx = Math.max(4, (104 - qrPixelSize) / 2);

        int cardSize = qrPixelSize + quietPx * 2;
        int cardX = (128 - cardSize) / 2;
        int cardY = 21 + Math.max(0, (102 - cardSize) / 2);

        // White quiet zone card with crisp dark outline
        fillRect(canvas, cardX - 1, cardY - 1, cardSize + 2, cardSize + 2, TOKEN_BLACK);
        fillRect(canvas, cardX, cardY, cardSize, cardSize, TOKEN_WHITE);

        int qrStartX = cardX + quietPx;
        int qrStartY = cardY + quietPx;
        for (int my = 0; my < qr.size(); my++) {
            for (int mx = 0; mx < qr.size(); mx++) {
                if (qr.modules()[my][mx]) {
                    fillRect(canvas, qrStartX + mx * scale, qrStartY + my * scale, scale, scale, TOKEN_BLACK);
                }
            }
        }
        return canvas;
    }

    private static int pickVersion(int byteLen) {
        for (int v = 1; v < VERSION_M_PARAMS.length; v++) {
            int headerBits = (v <= 9) ? 12 : 20;
            int totalDataBits = VERSION_M_PARAMS[v][0] * 8;
            if (headerBits + byteLen * 8 <= totalDataBits) {
                return v;
            }
        }
        throw new IllegalArgumentException("QR payload too long for Version 10-M (" + byteLen + " bytes)");
    }

    private static byte[] encodeByteStream(byte[] rawBytes, int version, int capacityBytes) {
        BitBuffer bits = new BitBuffer();
        bits.appendBits(0b0100, 4); // Byte mode
        bits.appendBits(rawBytes.length, version <= 9 ? 8 : 16);
        for (byte b : rawBytes) {
            bits.appendBits(b & 0xFF, 8);
        }
        int capacityBits = capacityBytes * 8;
        int terminator = Math.min(4, capacityBits - bits.bitLength());
        bits.appendBits(0, terminator);
        while (bits.bitLength() % 8 != 0) {
            bits.appendBits(0, 1);
        }
        byte[] padBytes = {(byte) 0xEC, (byte) 0x11};
        int padIdx = 0;
        while (bits.bitLength() < capacityBits) {
            bits.appendBits(padBytes[padIdx % 2] & 0xFF, 8);
            padIdx++;
        }
        return bits.toByteArray();
    }

    private static byte[] buildInterleavedStream(byte[] dataCodewords, int[] params) {
        int eccLen = params[1];
        int g1Count = params[2];
        int g1Data = params[3];
        int g2Count = params[4];
        int g2Data = params[5];
        int totalBlocks = g1Count + g2Count;

        byte[][] dataBlocks = new byte[totalBlocks][];
        byte[][] eccBlocks = new byte[totalBlocks][];
        byte[] divisor = rsGeneratorPoly(eccLen);

        int offset = 0;
        int maxDataLen = Math.max(g1Data, g2Data);
        for (int b = 0; b < totalBlocks; b++) {
            int len = b < g1Count ? g1Data : g2Data;
            byte[] block = Arrays.copyOfRange(dataCodewords, offset, offset + len);
            offset += len;
            dataBlocks[b] = block;
            eccBlocks[b] = rsComputeRemainder(block, divisor, eccLen);
        }

        byte[] out = new byte[dataCodewords.length + totalBlocks * eccLen];
        int outIdx = 0;
        for (int i = 0; i < maxDataLen; i++) {
            for (int b = 0; b < totalBlocks; b++) {
                if (i < dataBlocks[b].length) {
                    out[outIdx++] = dataBlocks[b][i];
                }
            }
        }
        for (int i = 0; i < eccLen; i++) {
            for (int b = 0; b < totalBlocks; b++) {
                out[outIdx++] = eccBlocks[b][i];
            }
        }
        return out;
    }

    private static byte[] rsGeneratorPoly(int degree) {
        byte[] poly = new byte[degree];
        poly[degree - 1] = 1;
        int root = 1;
        for (int i = 0; i < degree; i++) {
            for (int j = 0; j < degree; j++) {
                poly[j] = (byte) gfMultiply(poly[j] & 0xFF, root);
                if (j + 1 < degree) {
                    poly[j] ^= poly[j + 1];
                }
            }
            root = gfMultiply(root, 2);
        }
        return poly;
    }

    private static byte[] rsComputeRemainder(byte[] data, byte[] divisor, int eccLen) {
        byte[] result = new byte[eccLen];
        for (byte b : data) {
            int factor = (b ^ result[0]) & 0xFF;
            System.arraycopy(result, 1, result, 0, eccLen - 1);
            result[eccLen - 1] = 0;
            for (int j = 0; j < eccLen; j++) {
                result[j] ^= (byte) gfMultiply(divisor[j] & 0xFF, factor);
            }
        }
        return result;
    }

    private static int gfMultiply(int x, int y) {
        if (x == 0 || y == 0) {
            return 0;
        }
        return EXP_TABLE[LOG_TABLE[x] + LOG_TABLE[y]];
    }

    private static void drawFunctionPatterns(int version, int size, boolean[][] modules, boolean[][] isFunction) {
        // Timing patterns
        for (int i = 0; i < size; i++) {
            setFunctionModule(modules, isFunction, 6, i, i % 2 == 0);
            setFunctionModule(modules, isFunction, i, 6, i % 2 == 0);
        }

        // Finder patterns + separators
        drawFinderPattern(size, modules, isFunction, 3, 3);
        drawFinderPattern(size, modules, isFunction, size - 4, 3);
        drawFinderPattern(size, modules, isFunction, 3, size - 4);

        // Alignment patterns
        int[] align = ALIGNMENT_POSITIONS[version];
        for (int i = 0; i < align.length; i++) {
            for (int j = 0; j < align.length; j++) {
                boolean nearTopLeft = i == 0 && j == 0;
                boolean nearTopRight = i == align.length - 1 && j == 0;
                boolean nearBottomLeft = i == 0 && j == align.length - 1;
                if (!nearTopLeft && !nearTopRight && !nearBottomLeft) {
                    drawAlignmentPattern(modules, isFunction, align[i], align[j]);
                }
            }
        }

        // Format info reservation + dark module
        drawFormatBits(size, modules, isFunction, 0);
        setFunctionModule(modules, isFunction, 8, size - 8, true);

        if (version >= 7) {
            drawVersionBits(version, size, modules, isFunction);
        }
    }

    private static void drawFinderPattern(int size, boolean[][] modules, boolean[][] isFunction, int cx, int cy) {
        for (int dy = -4; dy <= 4; dy++) {
            for (int dx = -4; dx <= 4; dx++) {
                int x = cx + dx;
                int y = cy + dy;
                if (x >= 0 && x < size && y >= 0 && y < size) {
                    int dist = Math.max(Math.abs(dx), Math.abs(dy));
                    setFunctionModule(modules, isFunction, x, y, dist != 2 && dist != 4);
                }
            }
        }
    }

    private static void drawAlignmentPattern(boolean[][] modules, boolean[][] isFunction, int cx, int cy) {
        for (int dy = -2; dy <= 2; dy++) {
            for (int dx = -2; dx <= 2; dx++) {
                int dist = Math.max(Math.abs(dx), Math.abs(dy));
                setFunctionModule(modules, isFunction, cx + dx, cy + dy, dist != 1);
            }
        }
    }

    private static void drawFormatBits(int size, boolean[][] modules, boolean[][] isFunction, int mask) {
        int data = (ECC_LEVEL_M_FORMAT_BITS << 3) | mask;
        int rem = data;
        for (int i = 0; i < 10; i++) {
            rem = (rem << 1) ^ (((rem >>> 9) & 1) * 0x537);
        }
        int bits = ((data << 10) | rem) ^ 0x5412;

        for (int i = 0; i <= 5; i++) {
            setFunctionModule(modules, isFunction, 8, i, ((bits >>> i) & 1) != 0);
        }
        setFunctionModule(modules, isFunction, 8, 7, ((bits >>> 6) & 1) != 0);
        setFunctionModule(modules, isFunction, 8, 8, ((bits >>> 7) & 1) != 0);
        setFunctionModule(modules, isFunction, 7, 8, ((bits >>> 8) & 1) != 0);
        for (int i = 9; i < 15; i++) {
            setFunctionModule(modules, isFunction, 14 - i, 8, ((bits >>> i) & 1) != 0);
        }

        for (int i = 0; i < 8; i++) {
            setFunctionModule(modules, isFunction, size - 1 - i, 8, ((bits >>> i) & 1) != 0);
        }
        for (int i = 8; i < 15; i++) {
            setFunctionModule(modules, isFunction, 8, size - 15 + i, ((bits >>> i) & 1) != 0);
        }
    }

    private static void drawVersionBits(int version, int size, boolean[][] modules, boolean[][] isFunction) {
        int rem = version;
        for (int i = 0; i < 12; i++) {
            rem = (rem << 1) ^ (((rem >>> 11) & 1) * 0x1F25);
        }
        int bits = (version << 12) | rem;
        for (int i = 0; i < 18; i++) {
            boolean bit = ((bits >>> i) & 1) != 0;
            int a = size - 11 + i % 3;
            int b = i / 3;
            setFunctionModule(modules, isFunction, a, b, bit);
            setFunctionModule(modules, isFunction, b, a, bit);
        }
    }

    private static void drawCodewords(int size, boolean[][] modules, boolean[][] isFunction, byte[] data) {
        int bitIdx = 0;
        int totalBits = data.length * 8;
        for (int right = size - 1; right >= 1; right -= 2) {
            if (right == 6) {
                right = 5;
            }
            for (int vert = 0; vert < size; vert++) {
                for (int j = 0; j < 2; j++) {
                    int x = right - j;
                    boolean upward = ((right + 1) & 2) == 0;
                    int y = upward ? size - 1 - vert : vert;
                    if (!isFunction[y][x] && bitIdx < totalBits) {
                        int byteVal = data[bitIdx >>> 3] & 0xFF;
                        boolean dark = ((byteVal >>> (7 - (bitIdx & 7))) & 1) != 0;
                        modules[y][x] = dark;
                        bitIdx++;
                    }
                }
            }
        }
    }

    private static void applyMask(int size, boolean[][] modules, boolean[][] isFunction, int mask) {
        for (int y = 0; y < size; y++) {
            for (int x = 0; x < size; x++) {
                if (isFunction[y][x]) {
                    continue;
                }
                boolean invert = switch (mask) {
                    case 0 -> (x + y) % 2 == 0;
                    case 1 -> y % 2 == 0;
                    case 2 -> x % 3 == 0;
                    case 3 -> (x + y) % 3 == 0;
                    case 4 -> (x / 3 + y / 2) % 2 == 0;
                    case 5 -> (x * y) % 2 + (x * y) % 3 == 0;
                    case 6 -> ((x * y) % 2 + (x * y) % 3) % 2 == 0;
                    case 7 -> ((x + y) % 2 + (x * y) % 3) % 2 == 0;
                    default -> false;
                };
                if (invert) {
                    modules[y][x] = !modules[y][x];
                }
            }
        }
    }

    private static int computePenalty(int size, boolean[][] modules) {
        int penalty = 0;
        // Horizontal and vertical runs >= 5
        for (int y = 0; y < size; y++) {
            boolean runColor = false;
            int runLen = 0;
            for (int x = 0; x < size; x++) {
                if (modules[y][x] == runColor) {
                    runLen++;
                } else {
                    if (runLen >= 5) {
                        penalty += runLen - 2;
                    }
                    runColor = modules[y][x];
                    runLen = 1;
                }
            }
            if (runLen >= 5) {
                penalty += runLen - 2;
            }
        }
        for (int x = 0; x < size; x++) {
            boolean runColor = false;
            int runLen = 0;
            for (int y = 0; y < size; y++) {
                if (modules[y][x] == runColor) {
                    runLen++;
                } else {
                    if (runLen >= 5) {
                        penalty += runLen - 2;
                    }
                    runColor = modules[y][x];
                    runLen = 1;
                }
            }
            if (runLen >= 5) {
                penalty += runLen - 2;
            }
        }
        // 2x2 blocks
        for (int y = 0; y < size - 1; y++) {
            for (int x = 0; x < size - 1; x++) {
                boolean c = modules[y][x];
                if (c == modules[y][x + 1] && c == modules[y + 1][x] && c == modules[y + 1][x + 1]) {
                    penalty += 3;
                }
            }
        }
        // Balance penalty
        int darkCount = 0;
        for (int y = 0; y < size; y++) {
            for (int x = 0; x < size; x++) {
                if (modules[y][x]) {
                    darkCount++;
                }
            }
        }
        int total = size * size;
        int k = Math.abs(darkCount * 20 - total * 10) / total;
        penalty += k * 10;
        return penalty;
    }

    private static void setFunctionModule(boolean[][] modules, boolean[][] isFunction, int x, int y, boolean dark) {
        modules[y][x] = dark;
        isFunction[y][x] = true;
    }

    private static void fillRect(byte[] canvas, int x0, int y0, int w, int h, byte color) {
        for (int y = Math.max(0, y0); y < Math.min(128, y0 + h); y++) {
            for (int x = Math.max(0, x0); x < Math.min(128, x0 + w); x++) {
                canvas[y * 128 + x] = color;
            }
        }
    }

    private static void drawShield(byte[] canvas, int ox, int oy) {
        String[] rows = {
                "..EEEEE..",
                ".EWWWWWE.",
                "EWBBBBWWE",
                "EWBWWWBWE",
                "EWWBBBWW.",
                ".EWWWWWE.",
                "..EEEEE..",
                "...EEE...",
                "....E...."
        };
        for (int y = 0; y < rows.length; y++) {
            String row = rows[y];
            for (int x = 0; x < row.length(); x++) {
                char ch = row.charAt(x);
                if (ch == 'E') {
                    fillRect(canvas, ox + x, oy + y, 1, 1, TOKEN_EMERALD);
                } else if (ch == 'W') {
                    fillRect(canvas, ox + x, oy + y, 1, 1, TOKEN_WHITE);
                } else if (ch == 'B') {
                    fillRect(canvas, ox + x, oy + y, 1, 1, TOKEN_BLACK);
                }
            }
        }
    }

    private static void drawPixelText(byte[] canvas, int ox, int oy, String text, byte color) {
        int cursorX = ox;
        for (int i = 0; i < text.length(); i++) {
            char ch = text.charAt(i);
            if (ch == ' ') {
                cursorX += 4;
                continue;
            }
            int[] glyph = glyph5x7(ch);
            for (int row = 0; row < 7; row++) {
                int bits = glyph[row];
                for (int col = 0; col < 5; col++) {
                    if (((bits >>> (4 - col)) & 1) != 0) {
                        fillRect(canvas, cursorX + col, oy + row, 1, 1, color);
                    }
                }
            }
            cursorX += 6;
        }
    }

    private static int[] glyph5x7(char c) {
        return switch (Character.toUpperCase(c)) {
            case 'A' -> new int[]{0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001};
            case 'C' -> new int[]{0b01110, 0b10001, 0b10000, 0b10000, 0b10000, 0b10001, 0b01110};
            case 'E' -> new int[]{0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b11111};
            case 'F' -> new int[]{0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b10000};
            case 'I' -> new int[]{0b11111, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b11111};
            case 'N' -> new int[]{0b10001, 0b11001, 0b10101, 0b10011, 0b10001, 0b10001, 0b10001};
            case 'O' -> new int[]{0b01110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110};
            case 'R' -> new int[]{0b11110, 0b10001, 0b10001, 0b11110, 0b10100, 0b10010, 0b10001};
            case 'S' -> new int[]{0b01111, 0b10000, 0b10000, 0b01110, 0b00001, 0b00001, 0b11110};
            case 'T' -> new int[]{0b11111, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100};
            case 'V' -> new int[]{0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01010, 0b00100};
            case 'Y' -> new int[]{0b10001, 0b10001, 0b01010, 0b00100, 0b00100, 0b00100, 0b00100};
            default -> new int[]{0, 0, 0, 0, 0, 0, 0};
        };
    }

    private static final class BitBuffer {
        private int bitLength = 0;
        private byte[] buf = new byte[64];

        void appendBits(int val, int numBits) {
            for (int i = numBits - 1; i >= 0; i--) {
                if ((bitLength >>> 3) >= buf.length) {
                    buf = Arrays.copyOf(buf, buf.length * 2);
                }
                if (((val >>> i) & 1) != 0) {
                    buf[bitLength >>> 3] |= (byte) (1 << (7 - (bitLength & 7)));
                }
                bitLength++;
            }
        }

        int bitLength() {
            return bitLength;
        }

        byte[] toByteArray() {
            return Arrays.copyOf(buf, (bitLength + 7) / 8);
        }
    }
}
