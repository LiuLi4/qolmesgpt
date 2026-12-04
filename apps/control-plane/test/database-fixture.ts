import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../dist/generated/prisma/client.js";

export async function isolatedDatabase(connectionString: string, beforeMigration?: string) {
  const schema = `qolmesgpt_test_${randomUUID().replaceAll("-", "")}`;
  const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  const url = new URL(connectionString);
  url.searchParams.set("schema", schema);
  url.searchParams.set("options", `-c search_path=${schema}`);
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }, { schema }) });
  async function close() {
    await prisma.$disconnect();
    try { await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
    finally { await admin.$disconnect(); }
  }
  try {
    await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    const directory = new URL("../prisma/migrations/", import.meta.url);
    async function applyMigration(name: string) {
      const sql = await readFile(new URL(`${name}/migration.sql`, directory), "utf8");
      const statements = sql.replace(/^--.*$/gm, "").split(";").map(part => part.trim()).filter(Boolean)
        .filter(statement => !['CREATE SCHEMA IF NOT EXISTS "public"', "BEGIN", "COMMIT"].includes(statement));
      await prisma.$transaction(async tx => {
        for (const statement of statements) await tx.$executeRawUnsafe(statement);
      }, { timeout: 30_000 });
    }
    for (const migration of (await readdir(directory, { withFileTypes: true })).filter(entry => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      if (migration.name === beforeMigration) break;
      await applyMigration(migration.name);
    }
    return { prisma, close, connectionString: url.toString(), applyMigration };
  } catch (error) {
    await close();
    throw error;
  }
}
