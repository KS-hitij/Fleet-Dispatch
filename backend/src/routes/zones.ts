import type { FastifyInstance } from "fastify";
import { sql } from "../db";
import type { GeoJSON } from "geojson";

interface ZoneRow {
    id: string;
    name: string;
    geometry: GeoJSON.Geometry;
}

export async function registerZoneRoutes(app: FastifyInstance) {
    app.get("/zones", async () => {
        const rows = await sql<ZoneRow[]>`
      SELECT id, name, ST_AsGeoJSON(geom)::json AS geometry
      FROM zones
      ORDER BY id
    `;

        return {
            type: "FeatureCollection" as const,
            features: rows.map((row) => ({
                type: "Feature" as const,
                id: row.id,
                properties: {
                    id: row.id,
                    name: row.name,
                },
                geometry: row.geometry,
            })),
        };
    });
}