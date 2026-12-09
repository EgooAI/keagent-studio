import pg from "pg";

async function checkDatabase() {
  const url = URL.parse(process.env.DATABASE_URL ?? "");
  if (!url || !["postgres:", "postgresql:"].includes(url.protocol)) {
    throw new Error("Set DATABASE_URL to a PostgreSQL URL.");
  }
  const target = `${url.hostname}:${url.port || "5432"}`;
  const client = new pg.Client({
    connectionString: url.href,
    connectionTimeoutMillis: 3000,
    query_timeout: 3000,
  });
  try {
    await client.connect();
    await client.query("SELECT 1");
    console.log(`PostgreSQL ${target}: ready`);
  } catch (error) {
    throw new Error(
      `PostgreSQL ${target}: connection check failed (${error.code || "timeout or connection error"}).`,
    );
  } finally {
    await client.end();
  }
}

checkDatabase().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
