import { NextResponse } from "next/server";
import { syncCalendars } from "@/lib/calendar-sync";

// Kalender-synk. Kaldes automatisk hvert 15. minut af GitHub Actions
// (.github/workflows/kalender-synk.yml) og en gang i døgnet af Vercel Cron.
// Beskyttet med CRON_SECRET, ligesom påmindelses-cron'en.
export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization");
  if (!process.env.CRON_SECRET || authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const result = await syncCalendars();
  return NextResponse.json(result, { status: result.ok ? 200 : 500 });
}
