"use server";

import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { verifyBlockSignature } from "@/lib/calendar-sync";

// Kaldes fra "Luk tiden"-siden, som du kommer til fra knappen i mailen.
// Linket er signeret, så kun links fra dine egne mails virker.
export async function setCalendarBlockClosed(formData: FormData) {
  const id = String(formData.get("id") ?? "");
  const sig = String(formData.get("sig") ?? "");
  const close = formData.get("close") === "ja";

  if (!id || !verifyBlockSignature(id, sig)) {
    redirect("/");
  }

  await prisma.calendarBlock.updateMany({
    where: { id },
    data: { closedByOwner: close },
  });

  redirect(`/luk-tid/${id}?sig=${sig}&gemt=${close ? "lukket" : "aaben"}`);
}
