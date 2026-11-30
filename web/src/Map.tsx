import { useEffect, useRef } from "react";
import * as maplibregl from 'maplibre-gl';
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";

maplibregl.setWorkerUrl(workerUrl);

export default function LiveMap() {
    const el = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const map = new maplibregl.Map({
            container: el.current!,
            style: "https://tiles.openfreemap.org/styles/liberty", // check OpenFreeMap docs for the current URL
            center: [80.2707, 13.0827], zoom: 11,

        });
        const pos = new Map<string, { lat: number; lng: number }>();

        map.on("load", () => {
            map.addSource("drivers", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
            map.addLayer({
                id: "drivers", type: "circle", source: "drivers",
                paint: { "circle-radius": 5, "circle-color": "#2563eb" }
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
            setInterval(() => {
                (map.getSource("drivers") as maplibregl.GeoJSONSource).setData({
                    type: "FeatureCollection",
                    features: [...pos].map(([id, p]) => ({
                        type: "Feature", properties: { id },
                        geometry: { type: "Point", coordinates: [p.lng, p.lat] }
                    })),
                });
            }, 100);
        });
        return () => map.remove();
    }, []);

    return <div ref={el} style={{ position: "fixed", inset: 0 }} />;
}