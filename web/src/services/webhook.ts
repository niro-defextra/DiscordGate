/** Optional Discord Webhook notifier for admin-channel recovery audit events (no bot required). */
export interface RecoveryWebhookNotifier {
  notifyRecoveryEvent(event: {
    action: "CREATED" | "APPROVED" | "CANCELLED" | "COMPLETED";
    recoveryId: string;
    minecraftUsername: string;
    actorDiscordId: string;
    details: string;
  }): Promise<void>;
}

export class FetchRecoveryWebhookNotifier implements RecoveryWebhookNotifier {
  constructor(
    private readonly webhookUrl?: string,
    private readonly fetchFn: typeof fetch = fetch
  ) {}

  async notifyRecoveryEvent(event: {
    action: "CREATED" | "APPROVED" | "CANCELLED" | "COMPLETED";
    recoveryId: string;
    minecraftUsername: string;
    actorDiscordId: string;
    details: string;
  }): Promise<void> {
    if (!this.webhookUrl) {
      return;
    }
    const content = [
      `**[DiscordGate Recovery ${event.action}]**`,
      `Minecraft: \`${event.minecraftUsername}\``,
      `Recovery ID: \`${event.recoveryId}\``,
      `Actor Discord ID: \`${event.actorDiscordId}\``,
      event.details
    ].join(" | ");

    try {
      await this.fetchFn(this.webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content }),
        signal: AbortSignal.timeout(4000)
      });
    } catch {
      // Never block or fail recovery workflow due to external webhook delivery failure
    }
  }
}
