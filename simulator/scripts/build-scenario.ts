import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SIM_ROOT = path.resolve(__dirname, "..");

export interface ScenarioRoute {
    id: string;
    origin: { lng: number; lat: number };
    destination: { lng: number; lat: number };
    distanceMeters: number;
    durationSeconds: number;
    /** GeoJSON [lng, lat] coordinate pairs */
    coordinates: Array<[number, number]>;
}

export interface NormalShiftScenario {
    name: string;
    seed: number;
    createdAt: string;
    bbox: { minLng: number; minLat: number; maxLng: number; maxLat: number };
    routes: ScenarioRoute[];
}

// Chennai metro bounding box by default (override via BBOX_MIN_LNG, etc.)
const BBOX = {
    minLng: Number(process.env.BBOX_MIN_LNG ?? 80.15),
    minLat: Number(process.env.BBOX_MIN_LAT ?? 12.95),
    maxLng: Number(process.env.BBOX_MAX_LNG ?? 80.32),
    maxLat: Number(process.env.BBOX_MAX_LAT ?? 13.18),
};

const SEED = Number(process.env.SEED ?? 42);
const NUM_POINTS = Math.max(20, Number(process.env.POINTS ?? 60));
const TARGET_ROUTES = Math.max(50, Number(process.env.ROUTES ?? 55));
const DELAY_MS = Math.max(150, Number(process.env.DELAY_MS ?? 250));
const OUT_FILE = process.env.OUT_FILE
    ? path.resolve(process.cwd(), process.env.OUT_FILE)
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

function randomPoint(rand: () => number): { lng: number; lat: number } {
    const lng = BBOX.minLng + rand() * (BBOX.maxLng - BBOX.minLng);
    const lat = BBOX.minLat + rand() * (BBOX.maxLat - BBOX.minLat);
    return {
        lng: Number(lng.toFixed(6)),
        lat: Number(lat.toFixed(6)),
    };
}

function sleep(ms: number) {
    return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function fetchOsrmRoute(
    a: { lng: number; lat: number },
    b: { lng: number; lat: number },
): Promise<{
    coordinates: Array<[number, number]>;
    distanceMeters: number;
    durationSeconds: number;
} | null> {
    const url =
        `https://router.project-osrm.org/route/v1/driving/` +
        `${a.lng},${a.lat};${b.lng},${b.lat}` +
        `?overview=full&geometries=geojson`;

    const res = await fetch(url, {
        headers: {
            "User-Agent": "fleet-dispatch-scenario-builder/1.0 (local-dev)",
        },
    });

    if (!res.ok) {
        console.warn(`[build-scenario] OSRM HTTP ${res.status} for ${a.lng},${a.lat} -> ${b.lng},${b.lat}`);
        return null;
    }

    const data = (await res.json()) as {
        code?: string;
        routes?: Array<{
            distance: number;
            duration: number;
            geometry?: { coordinates?: Array<[number, number]> };
        }>;
    };

    const route = data.routes?.[0];
    const coords = route?.geometry?.coordinates;
    if (data.code !== "Ok" || !route || !coords || coords.length < 2) {
        return null;
    }

    return {
        coordinates: coords,
        distanceMeters: route.distance,
        durationSeconds: route.duration,
    };
}

async function main() {
    const rand = mulberry32(SEED);
    const points = Array.from({ length: NUM_POINTS }, () => randomPoint(rand));

    // Build ordered pairs from the generated points
    const pairs: Array<[{ lng: number; lat: number }, { lng: number; lat: number }]> = [];
    for (let i = 0; i < points.length && pairs.length < TARGET_ROUTES + 15; i++) {
        for (let j = 0; j < points.length && pairs.length < TARGET_ROUTES + 15; j++) {
            if (i === j) continue;
            // Skip near-identical points so routes have real distance
            const dLng = points[i].lng - points[j].lng;
            const dLat = points[i].lat - points[j].lat;
            if (Math.hypot(dLng, dLat) < 0.015) continue;
            pairs.push([points[i], points[j]]);
        }
    }

    console.log(
        `[build-scenario] Generated ${points.length} points; querying OSRM for up to ${TARGET_ROUTES} routes (delay=${DELAY_MS}ms)...`,
    );

    const routes: ScenarioRoute[] = [];
    for (let idx = 0; idx < pairs.length && routes.length < TARGET_ROUTES; idx++) {
        const [origin, destination] = pairs[idx];
        try {
            const osrm = await fetchOsrmRoute(origin, destination);
            if (osrm) {
                const routeId = `R-${String(routes.length + 1).padStart(3, "0")}`;
                routes.push({
                    id: routeId,
                    origin,
                    destination,
                    distanceMeters: osrm.distanceMeters,
                    durationSeconds: osrm.durationSeconds,
                    coordinates: osrm.coordinates,
                });
                console.log(
                    `[build-scenario] [${routes.length}/${TARGET_ROUTES}] ${routeId}: ${osrm.coordinates.length} pts, ${(osrm.distanceMeters / 1000).toFixed(1)} km`,
                );
            }
        } catch (err) {
            console.warn(`[build-scenario] Request error:`, err instanceof Error ? err.message : err);
        }

        if (routes.length < TARGET_ROUTES && idx + 1 < pairs.length) {
            await sleep(DELAY_MS);
        }
    }

    if (routes.length < 50) {
        throw new Error(
            `Only collected ${routes.length} routes (minimum required: 50). Try increasing DELAY_MS or checking network access.`,
        );
    }

    const scenario: NormalShiftScenario = {
        name: "normal-shift",
        seed: SEED,
        createdAt: new Date().toISOString(),
        bbox: BBOX,
        routes,
    };

    await fs.mkdir(path.dirname(OUT_FILE), { recursive: true });
    await fs.writeFile(OUT_FILE, JSON.stringify(scenario, null, 2), "utf8");
    console.log(`[build-scenario] Saved ${routes.length} routes to ${OUT_FILE}`);
}

main().catch((err) => {
    console.error("[build-scenario] Fatal:", err);
    process.exit(1);
});