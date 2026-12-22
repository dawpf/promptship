export function GET(request: Request) {
  const commit = process.env.PROMPTSHIP_RELEASE;
  if (commit && new URL(request.url).searchParams.get("version") === "1")
    return Response.json(
      { service: "promptship", commit },
      { headers: { "Cache-Control": "no-store" } },
    );
  return Response.json(
    { service: "promptship", status: "ok" },
    { headers: { "Cache-Control": "no-store" } },
  );
}
