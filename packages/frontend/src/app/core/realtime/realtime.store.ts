import { Injectable, signal } from "@angular/core";
import { io, type Socket } from "socket.io-client";
import { environment } from "../../../environments/environment";

@Injectable({ providedIn: "root" })
export class RealtimeStore {
  readonly lastEvent = signal<{ type: string; at: number } | null>(null);
  readonly connected = signal(false);
  private socket: Socket | null = null;

  connect(accessToken: string): void {
    this.disconnect();
    this.socket = io(environment.wsUrl, {
      path: "/realtime",
      transports: ["websocket"],
      auth: { token: accessToken },
    });
    this.socket.on("connect", () => this.connected.set(true));
    this.socket.on("disconnect", () => this.connected.set(false));
    this.socket.onAny((event) => {
      this.lastEvent.set({ type: String(event), at: Date.now() });
    });
  }

  disconnect(): void {
    this.socket?.disconnect();
    this.socket = null;
    this.connected.set(false);
  }
}
