import { useEffect, useRef } from "react";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";

maplibregl.setWorkerUrl(workerUrl);

interface ZoneFeature {
    type: "Feature";
    id?: string;
    properties: { id: string; name: string };
    geometry: {
        type: string;
        coordinates: unknown;
    };
}

interface ZoneFeatureCollection {
    type: "FeatureCollection";
    features: ZoneFeature[];
}

function getGeometryCenter(geom: ZoneFeature["geometry"]): [number, number] {
    const coords: Array<[number, number]> = [];

    const collect = (node: unknown) => {
        if (!Array.isArray(node)) return;
        if (typeof node[0] === "number" && typeof node[1] === "number") {
            coords.push([node[0], node[1]]);
            return;
        }
        for (const child of node) collect(child);
    };

    collect(geom.coordinates);
    if (coords.length === 0) return [80.235, 13.065];

    let minLng = Infinity;
    let maxLng = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (const [lng, lat] of coords) {
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
    }
    return [(minLng + maxLng) / 2, (minLat + maxLat) / 2];
}

export default function LiveMap() {
    const el = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!el.current) return;

        const map = new maplibregl.Map({
            container: el.current,
            style: "https://tiles.openfreemap.org/styles/liberty",
            center: [80.235, 13.065],
            zoom: 11,
        });
        const pos = new Map<string, { lat: number; lng: number }>();

        map.on("load", async () => {
            // Zones layers (low-opacity fill, outline, and name labels)
            map.addSource("zones", {
                type: "geojson",
                data: { type: "FeatureCollection", features: [] },
            });
            map.addSource("zone-labels", {
                type: "geojson",
                data: { type: "FeatureCollection", features: [] },
            });

            map.addLayer({
                id: "zones-fill",
                type: "fill",
                source: "zones",
                paint: {
                    "fill-color": [
                        "match",
                        ["get", "id"],
                        "north", "#0ea5e9",
                        "central", "#10b981",
                        "south", "#f59e0b",
                        "#6366f1",
                    ],
                    "fill-opacity": 0.14,
                },
            });

            map.addLayer({
                id: "zones-outline",
                type: "line",
                source: "zones",
                paint: {
                    "line-color": [
                        "match",
                        ["get", "id"],
                        "north", "#0284c7",
                        "central", "#059669",
                        "south", "#d97706",
                        "#4f46e5",
                    ],
                    "line-width": 2,
                    "line-opacity": 0.75,
                },
            });

            map.addLayer({
                id: "zone-labels",
                type: "symbol",
                source: "zone-labels",
                layout: {
                    "text-field": ["get", "name"],
                    "text-size": 13,
                    "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
                    "text-allow-overlap": true,
                },
                paint: {
                    "text-color": "#0f172a",
                    "text-halo-color": "#ffffff",
                    "text-halo-width": 2,
                },
            });

            try {
                const res = await fetch("http://localhost:3000/zones");
                if (res.ok) {
                    const zonesData = (await res.json()) as ZoneFeatureCollection;
                    (map.getSource("zones") as maplibregl.GeoJSONSource).setData(zonesData as any);

                    const labelFeatures = zonesData.features.map((f) => ({
                        type: "Feature" as const,
                        properties: { name: f.properties.name },
                        geometry: {
                            type: "Point" as const,
                            coordinates: getGeometryCenter(f.geometry),
                        },
                    }));

                    (map.getSource("zone-labels") as maplibregl.GeoJSONSource).setData({
                        type: "FeatureCollection",
                        features: labelFeatures,
                    });
                }
            } catch (err) {
                console.error("[LiveMap] Failed to fetch /zones:", err);
            }

            // Drivers source + circle layer
            map.addSource("drivers", {
                type: "geojson",
                data: { type: "FeatureCollection", features: [] },
            });
            map.addLayer({
                id: "drivers",
                type: "circle",
                source: "drivers",
                paint: { "circle-radius": 5, "circle-color": "#2563eb" },
            });

            const ws = new WebSocket("ws://localhost:3000/ws/dispatcher");
            ws.onmessage = (e) => {
                const m = JSON.parse(e.data);
                const now = Date.now();
                for (const it of m.items) {
                    pos.set(it.driverId, it);
                    // latency = time from simulator send to this moment
                    (window as any).__lat = [...((window as any).__lat ?? []).slice(-500), now - it.sentAt];
                }
            };

            // v0: redraw at 10 fps (add interpolation on Tuesday)
            const intervalId = window.setInterval(() => {
                const src = map.getSource("drivers") as maplibregl.GeoJSONSource | undefined;
                src?.setData({
                    type: "FeatureCollection",
                    features: [...pos].map(([id, p]) => ({
                        type: "Feature",
                        properties: { id },
                        geometry: { type: "Point", coordinates: [p.lng, p.lat] },
                    })),
                });
            }, 100);

            map.once("remove", () => {
                window.clearInterval(intervalId);
                ws.close();
            });
        });

        return () => map.remove();
    }, []);

    return <div ref={el} style={{ position: "fixed", inset: 0 }} />;
}