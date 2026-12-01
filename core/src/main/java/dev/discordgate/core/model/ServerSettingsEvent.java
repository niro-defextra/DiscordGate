package dev.discordgate.core.model;

/**
 * Real-time per-server settings update pushed over SSE or returned by heartbeat.
 */
public record ServerSettingsEvent(boolean returnEffectsEnabled) {}
