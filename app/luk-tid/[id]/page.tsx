import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { verifyBlockSignature } from "@/lib/calendar-sync";
import { setCalendarBlockClosed } from "@/lib/actions/calendar-block";

export const metadata: Metadata = {
  title: "Luk tid",
  robots: { index: false, follow: false },
};

// Siden du lander på, når du trykker "Luk tiden" i en mail om en familieplan.
// Selve lukningen sker først, når du trykker på knappen her - så mailprogrammer,
// der "kigger" på links på forhånd, ikke kan lukke tiden ved et uheld.
export default async function LukTidPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const sig = typeof query.sig === "string" ? query.sig : "";
  const saved = typeof query.gemt === "string" ? query.gemt : "";

  if (!verifyBlockSignature(id, sig)) notFound();

  const block = await prisma.calendarBlock.findUnique({ where: { id } });
  if (!block) notFound();

  const timeText =
    block.startTime === "00:00" && block.endTime === "24:00"
      ? "hele dagen"
      : `kl. ${block.startTime}–${block.endTime === "24:00" ? "midnat" : block.endTime}`;
  const isRemoved = block.status === "fjernet";

  return (
    <div className="mx-auto flex min-h-[70vh] max-w-sm flex-col justify-center px-4 py-16">
      <h1 className="mb-6 text-center font-serif text-3xl text-ink">
        {block.closedByOwner ? "Tiden er lukket" : "Skal tiden lukkes?"}
      </h1>

      <div className="mb-6 rounded-xl border border-beige bg-white px-4 py-4">
        <p className="font-medium text-ink">{block.title}</p>
        <p className="text-sm text-ink/70">
          {block.date}, {timeText}
        </p>
        <p className="text-xs text-ink/50">Kalender: {block.calendar}</p>
      </div>

      {saved && (
        <p className="mb-4 rounded-xl bg-green-50 px-4 py-3 text-center text-sm text-green-800">
          {saved === "lukket" ? "Gemt - kunder kan ikke booke i det tidsrum." : "Gemt - tiden er åben igen."}
        </p>
      )}

      {isRemoved ? (
        <p className="text-center text-sm text-ink/70">
          Planen er slettet fra kalenderen, så der er ikke noget at lukke.
        </p>
      ) : (
        <form action={setCalendarBlockClosed}>
          <input type="hidden" name="id" value={block.id} />
          <input type="hidden" name="sig" value={sig} />
          <input type="hidden" name="close" value={block.closedByOwner ? "nej" : "ja"} />
          <button
            type="submit"
            className="w-full rounded-full bg-ink px-6 py-4 text-lg font-medium text-white transition-opacity hover:opacity-90"
          >
            {block.closedByOwner ? "Åbn tiden igen" : "Luk tiden"}
          </button>
        </form>
      )}
    </div>
  );
}
