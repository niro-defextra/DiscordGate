import type { Response } from "express";

export interface SignedApprovalSsePayload {
  connectionSessionId: string;
  username: string;
  offlineUuid: string;
  approvedAt: string;
  approvalNonce: string;
  approvalSignature: string;
}

export interface LoginDeniedSsePayload {
  connectionSessionId: string;
  username: string;
  reason: "denied" | "expired" | "locked" | "too_many_attempts";
}

/** Tracks active SSE streams per Minecraft server ID to push instant approval/denial events. */
export class ModEventBus {
  private readonly clientsByServer = new Map<string, Set<Response>>();

  subscribe(serverId: string, res: Response): () => void {
    let set = this.clientsByServer.get(serverId);
    if (!set) {
      set = new Set<Response>();
      this.clientsByServer.set(serverId, set);
    }
    set.add(res);

    return () => {
      const current = this.clientsByServer.get(serverId);
      if (!current) return;
      current.delete(res);
      if (current.size === 0) {
        this.clientsByServer.delete(serverId);
      }
    };
  }

  emitPlayerLinked(serverId: string, payload: SignedApprovalSsePayload): void {
    this.emit(serverId, "player_linked", payload);
  }

  emitLoginApproved(serverId: string, payload: SignedApprovalSsePayload): void {
    this.emit(serverId, "login_approved", payload);
  }

  emitLoginDenied(serverId: string, payload: LoginDeniedSsePayload): void {
    this.emit(serverId, "login_denied", payload);
  }

  emitServerSettings(serverId: string, payload: { returnEffectsEnabled: boolean }): void {
    this.emit(serverId, "server_settings", payload);
  }

  private emit(serverId: string, eventName: string, payload: unknown): void {
    const clients = this.clientsByServer.get(serverId);
    if (!clients || clients.size === 0) {
      return;
    }
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of clients) {
      res.write(frame);
    }
  }
}
