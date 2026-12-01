import Fastify from "fastify";
import websocket from "@fastify/websocket";
import { GpsUpdate, type PositionItem } from "@fleet/shared";
import { registerZoneRoutes } from "./routes/zones";
import { ensureDriverExists } from "./drivers";
import cors from "@fastify/cors";

const app = Fastify();
await app.register(cors, { origin: true });
await registerZoneRoutes(app);
await app.register(websocket);

const dispatchers = new Set<any>();
const latest = new Map<string, PositionItem>();
let pending: PositionItem[] = [];

app.get("/ws/driver", { websocket: true }, (socket) => {
    socket.on("message", async (raw: Buffer) => {
        const msg = GpsUpdate.safeParse(JSON.parse(raw.toString()));
        if (!msg.success) return;
        await ensureDriverExists(msg.data.driverId);
        const item = { ...msg.data, serverAt: Date.now() };
        latest.set(item.driverId, item);
        pending.push(item);
    });
});

app.get("/ws/dispatcher", { websocket: true }, (socket) => {
    dispatchers.add(socket);
    socket.send(JSON.stringify({ type: "snapshot", items: [...latest.values()] }));
    socket.on("close", () => dispatchers.delete(socket));
});

// coalesce into one frame every 150 ms
setInterval(() => {
    if (!pending.length) return;
    const frame = JSON.stringify({ type: "positions", items: pending });
    pending = [];
    for (const s of dispatchers) if (s.readyState === 1) s.send(frame);
}, 150);

await app.listen({ port: 3000 });

console.log("Listening on ");
