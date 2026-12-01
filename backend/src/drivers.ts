import { sql } from "./db";

const knownDrivers = new Set<string>();

export async function ensureDriverExists(driverId: string, name?: string): Promise<void> {
    if (knownDrivers.has(driverId)) return;

    const displayName = name ?? `Driver ${driverId}`;
    await sql`
    INSERT INTO drivers (id, name)
    VALUES (${driverId}, ${displayName})
    ON CONFLICT (id) DO NOTHING
  `;
    knownDrivers.add(driverId);
}