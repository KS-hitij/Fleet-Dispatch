import postgres from "postgres";
export const sql = postgres(process.env.DATABASE_URL ?? "postgres://postgres:fleet@localhost:5432/fleet");

