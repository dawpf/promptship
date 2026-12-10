export function GET() {
  return Response.json(
    { service: "promptship", status: "ok" },
    { headers: { "Cache-Control": "no-store" } },
  );
}
