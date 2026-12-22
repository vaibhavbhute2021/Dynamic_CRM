import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import type { JwtService } from "../modules/auth/jwt.js";

export interface RealtimeGateway {
  io: Server;
  emitTenant: (tenantId: string, event: string, payload: unknown) => void;
  close: () => Promise<void>;
}

export function attachRealtimeGateway(opts: {
  server: HttpServer;
  jwt: JwtService;
  corsOrigins: string[];
}): RealtimeGateway {
  const io = new Server(opts.server, {
    path: "/realtime",
    cors: { origin: opts.corsOrigins, credentials: true },
    transports: ["websocket"],
  });

  io.use(async (socket, next) => {
    try {
      const token =
        typeof socket.handshake.auth?.["token"] === "string"
          ? socket.handshake.auth["token"]
          : typeof socket.handshake.headers.authorization === "string" &&
              socket.handshake.headers.authorization.startsWith("Bearer ")
            ? socket.handshake.headers.authorization.slice("Bearer ".length)
            : "";
      if (!token) {
        next(new Error("UNAUTHENTICATED"));
        return;
      }
      const claims = await opts.jwt.verifyAccessToken(token, "access");
      socket.data["tenantId"] = claims.tid;
      socket.data["userId"] = claims.sub;
      next();
    } catch {
      next(new Error("UNAUTHENTICATED"));
    }
  });

  io.on("connection", (socket) => {
    const tenantId = String(socket.data["tenantId"] ?? "");
    if (tenantId) {
      void socket.join(`tenant:${tenantId}`);
    }
  });

  return {
    io,
    emitTenant(tenantId, event, payload) {
      io.to(`tenant:${tenantId}`).emit(event, payload);
    },
    async close() {
      await io.close();
    },
  };
}
