import fs from "node:fs";
import path from "node:path";
import WebSocket from "ws";
import type { GpsUpdate } from "@fleet/shared";
import type { NormalShiftScenario, ScenarioRoute } from "../scripts/build-scenario";
import { fileURLToPath } from "node:url";

function parseCliArgs(argv: string[]) {
    const args: Record<string, string> = {};
    for (let i = 0; i < argv.length; i++) {
        const token = argv[i];
        if (!token.startsWith("--")) continue;

        const eqIdx = token.indexOf("=");
        if (eqIdx !== -1) {
            args[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
            continue;
        }

        const key = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
            args[key] = next;
            i++;
        } else {
            args[key] = "true";
        }
    }
    return args;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SIM_ROOT = path.resolve(__dirname, "..");

const cli = parseCliArgs(process.argv.slice(2));

const N = Math.max(1, Number(cli.drivers ?? process.env.DRIVERS ?? 50));
const SPEED = Math.max(0.1, Number(cli.speed ?? process.env.SPEED ?? 1));
const WS_URL = cli["ws-url"] ?? process.env.WS_URL ?? "ws://localhost:3000/ws/driver";

const rawScenarioArg = cli.scenario ?? process.env.SCENARIO_FILE;
const SCENARIO_PATH = rawScenarioArg
    ? path.resolve(process.cwd(), rawScenarioArg)
    : path.join(SIM_ROOT, "scenarios", "normal-shift.json");

function mulberry32(a: number) {
    return () => {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function haversineMeters(a: [number, number], b: [number, number]): number {
    const R = 6_371_000;
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const dLat = toRad(b[1] - a[1]);
    const dLng = toRad(b[0] - a[0]);
    const lat1 = toRad(a[1]);
    const lat2 = toRad(b[1]);
    const h =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function offsetCoordsMeters(
    lat: number,
    lng: number,
    distanceMeters: number,
    bearingRad: number,
): { lat: number; lng: number } {
    const dLat = (distanceMeters * Math.cos(bearingRad)) / 111_320;
    const cosLat = Math.max(0.01, Math.cos((lat * Math.PI) / 180));
    const dLng = (distanceMeters * Math.sin(bearingRad)) / (111_320 * cosLat);
    return { lat: lat + dLat, lng: lng + dLng };
}

interface IndexedRoute {
    coords: Array<[number, number]>;
    segLengths: number[];
    cumLengths: number[]; // length 0 at start, totalMeters at end
    totalMeters: number;
}

function indexRoute(route: ScenarioRoute): IndexedRoute {
    const coords = route.coordinates;
    const segLengths: number[] = [];
    const cumLengths: number[] = [0];
    let total = 0;

    for (let i = 0; i < coords.length - 1; i++) {
        const len = haversineMeters(coords[i], coords[i + 1]);
        segLengths.push(len);
        total += len;
        cumLengths.push(total);
    }

    return {
        coords,
        segLengths,
        cumLengths,
        totalMeters: Math.max(total, 1),
    };
}

function positionAtDistance(poly: IndexedRoute, distanceMeters: number): { lng: number; lat: number } {
    const wrapped = ((distanceMeters % poly.totalMeters) + poly.totalMeters) % poly.totalMeters;

    // Find segment containing `wrapped`
    let segIdx = 0;
    while (
        segIdx < poly.segLengths.length - 1 &&
        poly.cumLengths[segIdx + 1] < wrapped
    ) {
        segIdx++;
    }

    const segStartDist = poly.cumLengths[segIdx];
    const segLen = poly.segLengths[segIdx] || 1;
    const t = Math.min(1, Math.max(0, (wrapped - segStartDist) / segLen));

    const [lng1, lat1] = poly.coords[segIdx];
    const [lng2, lat2] = poly.coords[segIdx + 1];

    return {
        lng: lng1 + (lng2 - lng1) * t,
        lat: lat1 + (lat2 - lat1) * t,
    };
}

const raw = JSON.parse(fs.readFileSync(SCENARIO_PATH, "utf8")) as NormalShiftScenario;
const rand = mulberry32(raw.seed ?? 42);
const indexedRoutes = raw.routes.map(indexRoute);

const drivers = Array.from({ length: N }, (_, i) => {
    const poly = indexedRoutes[i % indexedRoutes.length];
    // ~8 to 18 m/s (~29 to 65 km/h) in real world, scaled by SPEED
    const speedMps = 8 + rand() * 10;
    const initialOffsetMeters = rand() * poly.totalMeters;
    return {
        id: `D-${String(i + 1).padStart(3, "0")}`,
        poly,
        speedMps,
        initialOffsetMeters,
        seq: 0,
        dropUntilMs: 0,
    };
});

const ws = new WebSocket(WS_URL);
const simStart = Date.now();
let ticks = 0;

ws.on("open", () => {
    console.log(
        `[simulator] connected (${drivers.length} drivers on ${indexedRoutes.length} OSRM routes, SPEED=${SPEED})`,
    );

    setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) return;

        const now = Date.now();
        const simElapsedSec = ((now - simStart) / 1000) * SPEED;
        const simTs = simStart + (now - simStart) * SPEED;

        let sent = 0;
        let dropped = 0;
        let noisy = 0;

        for (const d of drivers) {
            if (now < d.dropUntilMs) {
                dropped++;
                continue;
            }
            if (rand() < 0.02) {
                const outageMs = 3000 + rand() * 5000;
                d.dropUntilMs = now + outageMs;
                dropped++;
                continue;
            }

            const traveled = d.initialOffsetMeters + simElapsedSec * d.speedMps;
            const basePos = positionAtDistance(d.poly, traveled);

            let { lat, lng } = basePos;
            let accuracy = 5;
            if (rand() < 0.01) {
                const errMeters = 150 + rand() * 350;
                const bearing = rand() * Math.PI * 2;
                ({ lat, lng } = offsetCoordsMeters(basePos.lat, basePos.lng, errMeters, bearing));
                accuracy = Math.round(50 + rand() * 100);
                noisy++;
            }

            const msg: GpsUpdate = {
                type: "gps",
                driverId: d.id,
                clientSeq: ++d.seq,
                lat,
                lng,
                accuracy,
                simTs,
                sentAt: Date.now(),
            };
            ws.send(JSON.stringify(msg));
            sent++;
        }

        ticks += 1;
        if (ticks % 10 === 0) {
            console.log(
                `[simulator] tick ${ticks}: sent=${sent} dropped=${dropped} noisy=${noisy}`,
            );
        }
    }, Math.max(10, Math.round(1000 / SPEED)));
});

ws.on("error", (err) => {
    console.error("[simulator] ws error:", err.message);
});

ws.on("close", (code, reason) => {
    console.log(`[simulator] ws closed (${code}): ${reason.toString()}`);
});