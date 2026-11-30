import { z } from "zod";

export const GpsUpdate = z.object({
    type: z.literal("gps"),
    driverId: z.string(),
    clientSeq: z.number().int(),  // monotonic per driver (needed later for offline sync)
    lat: z.number(),
    lng: z.number(),
    accuracy: z.number(),         // metres
    simTs: z.number(),            // simulated epoch ms
    sentAt: z.number(),           // real epoch ms, for latency measurement
});
export type GpsUpdate = z.infer<typeof GpsUpdate>;

// server -> dispatcher
export type PositionItem = GpsUpdate & { serverAt: number };
export type DispatcherMsg =
    | { type: "snapshot"; items: PositionItem[] }
    | { type: "positions"; items: PositionItem[] };