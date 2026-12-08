import { createHash, createHmac, timingSafeEqual } from "crypto";
import ical, { type VEvent, type EventInstance } from "node-ical";
import { prisma } from "@/lib/prisma";
import { SITE_URL } from "@/lib/site-config";
import { addDaysToDateString, getTodayDateInCopenhagen, rangesOverlap } from "@/lib/availability";
import {
  sendCalendarBlockClosedEmail,
  sendCalendarBlockQuestionEmail,
  sendCalendarBlockReopenedEmail,
} from "@/lib/email";

// -----------------------------------------------------------------------
// Kalender-synk: holder automatisk øje med dine Apple-kalendere og lukker
// ledige tider på hjemmesiden, når du har andre planer.
//
// Regler (ret dem gerne herunder i classifyEvent):
//  - Alt i kalenderen "Sophie arbejde"          -> tiden lukkes + mail
//  - "Familie": planer der starter med "S:"     -> tiden lukkes + mail
//  - "Familie": planer med "M:", "F:" eller "O:" -> ignoreres
//  - "Familie": "vagt", "aftenvagt", "morgenvagt" (mors arbejde) -> ignoreres
//  - "Familie": alt andet (fx "Juleaften")      -> mail med en "Luk tiden"-knap,
//                                                  du bestemmer selv
//
// Kalenderne hentes via deres "offentlige" links fra Apple Kalender, som
// gemmes i Vercel som miljøvariablerne KALENDER_SOPHIE_ARBEJDE_URL og
// KALENDER_FAMILIE_URL. Linkene vises aldrig for kunderne.
// -----------------------------------------------------------------------

type CalendarName = "Sophie arbejde" | "Familie";

const CALENDARS: { name: CalendarName; envVar: string }[] = [
  { name: "Sophie arbejde", envVar: "KALENDER_SOPHIE_ARBEJDE_URL" },
  { name: "Familie", envVar: "KALENDER_FAMILIE_URL" },
];

// Hvor mange dage frem vi kigger i kalenderne.
const DAYS_AHEAD = 120;

// "luk" = tiden lukkes automatisk. "spoerg" = du får en mail og bestemmer selv.
export type BlockKind = "luk" | "spoerg";

export function classifyEvent(calendar: CalendarName, title: string): BlockKind | "ignorer" {
  if (calendar === "Sophie arbejde") return "luk";

  if (/^\s*S\s*:/i.test(title)) return "luk"; // Dine planer
  if (/^\s*[MFO]\s*:/i.test(title)) return "ignorer"; // Mor, far, Oliver
  if (/vagt/i.test(title)) return "ignorer"; // Mors vagter (vagt, aftenvagt, morgenvagt)
  return "spoerg"; // Fx "Juleaften" - du bestemmer selv
}

// Et stykke af en plan på én bestemt dag (en plan over midnat bliver delt i to).
type Segment = {
  eventKey: string;
  calendar: CalendarName;
  title: string;
  kind: BlockKind;
  date: string;
  startTime: string;
  endTime: string;
};

// Omregner et tidspunkt til dansk dato + klokkeslæt.
function toCopenhagen(date: Date): { date: string; time: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "Europe/Copenhagen",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value])
  );
  const hour = parts.hour === "24" ? "00" : parts.hour;
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${hour}:${parts.minute}` };
}

// Heldagsbegivenheder (fx "Juleaften") har kun en dato. node-ical gemmer dem
// som midnat i serverens tidszone, så vi læser datoen i den lokale tid.
function fullDayDate(date: Date): string {
  const y = date.getFullYear().toString().padStart(4, "0");
  const m = (date.getMonth() + 1).toString().padStart(2, "0");
  const d = date.getDate().toString().padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function titleOf(summary: unknown): string {
  if (typeof summary === "string") return summary.trim();
  if (summary && typeof summary === "object" && "val" in summary) {
    return String((summary as { val: unknown }).val).trim();
  }
  return "(uden titel)";
}

function makeKey(...parts: string[]): string {
  return createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 32);
}

// Deler en forekomst af en plan op i et stykke pr. dag.
function instanceToSegments(
  calendar: CalendarName,
  uid: string,
  instance: EventInstance
): Segment[] {
  const title = titleOf(instance.summary);
  const kind = classifyEvent(calendar, title);
  if (kind === "ignorer") return [];

  // Planer markeret som "ledig" (TRANSP:TRANSPARENT) blokerer ikke.
  if ((instance.event as VEvent & { transparency?: string }).transparency === "TRANSPARENT") {
    return [];
  }

  const segments: Segment[] = [];
  const push = (date: string, startTime: string, endTime: string) => {
    if (startTime >= endTime) return;
    segments.push({
      eventKey: makeKey(calendar, uid, date, startTime, endTime, title),
      calendar,
      title,
      kind,
      date,
      startTime,
      endTime,
    });
  };

  if (instance.isFullDay) {
    const first = fullDayDate(instance.start);
    const endExclusive = instance.end ? fullDayDate(instance.end) : addDaysToDateString(first, 1);
    for (let d = first; d < endExclusive || d === first; d = addDaysToDateString(d, 1)) {
      push(d, "00:00", "24:00");
      if (addDaysToDateString(d, 1) >= endExclusive) break;
    }
    return segments;
  }

  const start = toCopenhagen(instance.start);
  const end = toCopenhagen(instance.end ?? instance.start);
  if (start.date === end.date) {
    push(start.date, start.time, end.time);
    return segments;
  }
  // Planen går over midnat: første dag til 24:00, hele dage imellem, sidste dag fra 00:00.
  push(start.date, start.time, "24:00");
  for (let d = addDaysToDateString(start.date, 1); d < end.date; d = addDaysToDateString(d, 1)) {
    push(d, "00:00", "24:00");
  }
  push(end.date, "00:00", end.time);
  return segments;
}

// Henter og læser én kalender. Kaster en fejl, hvis den ikke kan hentes.
export async function fetchCalendarSegments(
  calendar: CalendarName,
  icsText: string,
  fromDate: string,
  toDate: string
): Promise<Segment[]> {
  const parsed = ical.sync.parseICS(icsText);
  const from = new Date(`${fromDate}T00:00:00Z`);
  const to = new Date(`${addDaysToDateString(toDate, 1)}T00:00:00Z`);

  const segments: Segment[] = [];
  for (const [uid, component] of Object.entries(parsed)) {
    if (!component || (component as { type?: string }).type !== "VEVENT") continue;
    const event = component as VEvent;
    // Overstyrede forekomster (RECURRENCE-ID) håndteres af expandRecurringEvent.
    if ((event as VEvent & { recurrenceid?: unknown }).recurrenceid && !event.rrule) {
      continue;
    }
    let instances: EventInstance[];
    try {
      instances = ical.expandRecurringEvent(event, { from, to, expandOngoing: true });
    } catch (error) {
      console.error(`Kunne ikke læse planen "${titleOf(event.summary)}":`, error);
      continue;
    }
    for (const instance of instances) {
      for (const segment of instanceToSegments(calendar, uid, instance)) {
        if (segment.date >= fromDate && segment.date <= toDate) segments.push(segment);
      }
    }
  }
  return segments;
}

async function downloadCalendar(url: string): Promise<string> {
  // Apple giver links der starter med "webcal://" - det er bare https.
  const httpsUrl = url.trim().replace(/^webcals?:\/\//i, "https://");
  const response = await fetch(httpsUrl, { cache: "no-store", signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const text = await response.text();
  if (!text.includes("BEGIN:VCALENDAR")) throw new Error("Svaret er ikke en kalender");
  return text;
}

export type SyncResult = {
  ok: boolean;
  errors: string[];
  added: number;
  removed: number;
  mailsSent: number;
};

// -----------------------------------------------------------------------
// Selve synkroniseringen. Køres hvert 15. minut og lige før en kunde booker.
// -----------------------------------------------------------------------
export async function syncCalendars(): Promise<SyncResult> {
  const result: SyncResult = { ok: true, errors: [], added: 0, removed: 0, mailsSent: 0 };
  const today = getTodayDateInCopenhagen();
  const lastDate = addDaysToDateString(today, DAYS_AHEAD);

  const configured = CALENDARS.filter((c) => process.env[c.envVar]);
  if (configured.length === 0) {
    result.ok = false;
    result.errors.push("Ingen kalender-links er sat op endnu.");
    return result;
  }

  // 1) Hent alle kalendere. Fejler én, rører vi IKKE dens gamle planer - ellers
  //    ville en midlertidig fejl hos Apple åbne alle dine lukkede tider igen.
  const currentSegments: Segment[] = [];
  const syncedCalendars: CalendarName[] = [];
  for (const calendar of configured) {
    try {
      const ics = await downloadCalendar(process.env[calendar.envVar]!);
      currentSegments.push(...(await fetchCalendarSegments(calendar.name, ics, today, lastDate)));
      syncedCalendars.push(calendar.name);
    } catch (error) {
      result.ok = false;
      result.errors.push(`Kunne ikke hente "${calendar.name}": ${(error as Error).message}`);
    }
  }

  const currentKeys = new Set(currentSegments.map((s) => s.eventKey));

  // 2) Gem nye planer (og genåbn dem, der var forsvundet og er kommet tilbage).
  const existing = await prisma.calendarBlock.findMany({
    where: { eventKey: { in: [...currentKeys] } },
  });
  const existingByKey = new Map(existing.map((b) => [b.eventKey, b]));
  for (const segment of currentSegments) {
    const found = existingByKey.get(segment.eventKey);
    if (!found) {
      await prisma.calendarBlock.createMany({ data: [segment], skipDuplicates: true });
      result.added += 1;
    } else if (found.status === "fjernet") {
      await prisma.calendarBlock.update({
        where: { id: found.id },
        data: { status: "aktiv", notifiedAt: null, closedByOwner: false },
      });
      result.added += 1;
    }
  }

  // 3) Planer der er slettet/flyttet i kalenderen -> markér som fjernet.
  const disappeared = await prisma.calendarBlock.findMany({
    where: {
      status: "aktiv",
      date: { gte: today },
      calendar: { in: syncedCalendars },
      eventKey: { notIn: [...currentKeys] },
    },
  });
  for (const block of disappeared) {
    const claimed = await prisma.calendarBlock.updateMany({
      where: { id: block.id, status: "aktiv" },
      data: { status: "fjernet" },
    });
    if (claimed.count !== 1) continue;
    result.removed += 1;
    // Fik du en mail om, at tiden blev lukket, får du også besked når den åbner igen.
    const wasBlocking = block.kind === "luk" || block.closedByOwner;
    if (block.notifiedAt && wasBlocking) {
      await sendCalendarBlockReopenedEmail(block);
      result.mailsSent += 1;
    }
  }

  // 4) Send mails om planer, der rammer dine ledige tider eller en booking.
  //    Planer der ikke rammer noget, giver ingen mail (ellers fik du en mail for
  //    hver GLS-vagt). Lægger du senere tider ind oven i dem, kommer mailen da.
  const unnotified = await prisma.calendarBlock.findMany({
    where: { status: "aktiv", notifiedAt: null, date: { gte: today } },
    orderBy: [{ date: "asc" }, { startTime: "asc" }],
  });
  if (unnotified.length > 0) {
    const dates = [...new Set(unnotified.map((b) => b.date))];
    const [windows, bookings] = await Promise.all([
      prisma.availabilityWindow.findMany({ where: { date: { in: dates } } }),
      prisma.booking.findMany({ where: { date: { in: dates } } }),
    ]);

    for (const block of unnotified) {
      const hitWindows = windows.filter(
        (w) => w.date === block.date && rangesOverlap(block.startTime, block.endTime, w.startTime, w.endTime)
      );
      const hitBookings = bookings.filter(
        (b) => b.date === block.date && rangesOverlap(block.startTime, block.endTime, b.startTime, b.endTime)
      );
      if (hitWindows.length === 0 && hitBookings.length === 0) continue;

      // "Gør krav på" mailen først, så den aldrig sendes to gange.
      const claimed = await prisma.calendarBlock.updateMany({
        where: { id: block.id, notifiedAt: null },
        data: { notifiedAt: new Date() },
      });
      if (claimed.count !== 1) continue;

      if (block.kind === "luk") {
        await sendCalendarBlockClosedEmail(block, hitBookings);
      } else {
        await sendCalendarBlockQuestionEmail(block, hitBookings, closeLinkFor(block.id));
      }
      result.mailsSent += 1;
    }
  }

  return result;
}

// -----------------------------------------------------------------------
// Hemmeligt link til "Luk tiden"-knappen i mailen. Linket er signeret med
// ADMIN_SESSION_SECRET, så kun links fra dine mails virker.
// -----------------------------------------------------------------------
export function signBlockId(id: string): string {
  const secret = process.env.ADMIN_SESSION_SECRET;
  if (!secret) throw new Error("ADMIN_SESSION_SECRET mangler.");
  return createHmac("sha256", secret).update(`luk-tid:${id}`).digest("hex");
}

export function verifyBlockSignature(id: string, signature: string): boolean {
  try {
    const expected = Buffer.from(signBlockId(id));
    const given = Buffer.from(signature);
    return expected.length === given.length && timingSafeEqual(expected, given);
  } catch {
    return false;
  }
}

function closeLinkFor(id: string): string {
  return `${SITE_URL}/luk-tid/${id}?sig=${signBlockId(id)}`;
}
