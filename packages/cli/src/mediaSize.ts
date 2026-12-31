type Envelope = {
  processed: number;
  nextCursor: string | null;
  saved: number;
  errors: { key: string; error: string }[];
};

function usage(): never {
  console.error(
    [
      "usage: pnpm media-size",
      "",
      "  w-media の画像の寸法を測って media_size に埋める。",
      "",
      "  記録済みの画像は測らないので、何度流しても壊れない。",
      "",
      "  環境変数 INGEST_URL / SIMILARITY_TOKEN が要る。",
    ].join("\n"),
  );
  process.exit(1);
}

function env(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`環境変数 ${name} が要る`);
    process.exit(1);
  }
  return v;
}

async function call(cursor: string | null): Promise<Envelope> {
  const res = await fetch(`${env("INGEST_URL")}/internal/media-size-backfill`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env("SIMILARITY_TOKEN")}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ cursor, limit: 50 }),
  });
  if (!res.ok) {
    throw new Error(`${res.status}: ${await res.text()}`);
  }
  return (await res.json()) as Envelope;
}

async function main(): Promise<void> {
  if (process.argv.slice(2).length > 0) usage();

  let cursor: string | null = null;
  let seen = 0;
  let saved = 0;
  const errors: Envelope["errors"] = [];

  // 途中のページで落ちても、そこまでの結果は出してから落ちる。
  try {
    for (;;) {
      const r: Envelope = await call(cursor);
      seen += r.processed;
      saved += r.saved;
      errors.push(...r.errors);
      console.error(`media-size: ${seen} objects, ${saved} saved`);
      if (r.nextCursor === null) break;
      cursor = r.nextCursor;
    }
  } finally {
    console.log(`${seen} objects, ${saved} saved, ${errors.length} errors`);
    for (const e of errors) {
      console.log(`error key=${e.key} ${e.error}`);
    }
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
