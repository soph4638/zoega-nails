"use server";

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getServiceById } from "@/lib/services";
import { addMinutesToTime, rangesOverlap, isAtLeast24HoursAway } from "@/lib/availability";
import { sendBookingConfirmationEmail, sendOwnerBookingNotificationEmail } from "@/lib/email";
import { syncCalendars } from "@/lib/calendar-sync";

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const TIME_REGEX = /^\d{2}:\d{2}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type BookingInput = {
  serviceId: string;
  date: string;
  startTime: string;
  customerName: string;
  customerPhone: string;
  customerEmail?: string;
  message?: string;
  imageUrl?: string;
};

export type BookingResult =
  | {
      success: true;
      booking: {
        date: string;
        startTime: string;
        endTime: string;
        serviceName: string;
        priceKr: number;
      };
    }
  | { success: false; error: string };

// Kastes internt når det ønskede tidsrum ikke (længere) kan bookes.
class BookingConflictError extends Error {}

// Opretter en booking. Tjekker lige inden vi gemmer - inde i en database-
// transaktion - at tiden stadig er ledig, så to kunder ikke kan ende med at
// booke det samme tidsrum, selvom de begge har siden åben samtidig.
export async function createBooking(input: BookingInput): Promise<BookingResult> {
  const service = getServiceById(input.serviceId);
  if (!service) {
    return { success: false, error: "Ukendt tjeneste." };
  }
  if (!DATE_REGEX.test(input.date) || !TIME_REGEX.test(input.startTime)) {
    return { success: false, error: "Ugyldig dato eller tidspunkt." };
  }

  // Tider der ligger mindre end 24 timer ude i fremtiden kan ikke længere
  // bookes, selv hvis de ellers ligger inden for et ledigt tidsrum.
  if (!isAtLeast24HoursAway(input.date, input.startTime)) {
    return {
      success: false,
      error:
        "Denne tid kan desværre ikke længere bookes, da der er mindre end 24 timer til den. Vælg venligst en anden tid.",
    };
  }

  const customerName = input.customerName.trim();
  const customerPhone = input.customerPhone.trim();
  const customerEmail = (input.customerEmail ?? "").trim();
  if (!customerName || !customerPhone) {
    return { success: false, error: "Navn og telefonnummer er påkrævet." };
  }
  if (customerEmail && !EMAIL_REGEX.test(customerEmail)) {
    return { success: false, error: "Indtast venligst en gyldig emailadresse." };
  }

  // Billedet uploades til Vercel Blob af klienten, inden denne action kaldes.
  // Her tjekker vi blot at den medsendte URL ligner en gyldig blob-URL.
  const imageUrl =
    input.imageUrl && /^https:\/\/.+\.public\.blob\.vercel-storage\.com\//.test(input.imageUrl)
      ? input.imageUrl
      : null;

  const endTime = addMinutesToTime(input.startTime, service.durationMinutes);

  // Tjek din kalender en ekstra gang lige før bookingen gemmes, så en plan du
  // lige har lagt ind også bliver fanget. Fejler det, booker vi som normalt.
  try {
    await syncCalendars();
  } catch (error) {
    console.error("Kalender-synk før booking fejlede:", error);
  }

  try {
    const booking = await prisma.$transaction(
      async (tx) => {
        const sameDayBookings = await tx.booking.findMany({
          where: { date: input.date },
        });
        const hasConflict = sameDayBookings.some((existing) =>
          rangesOverlap(input.startTime, endTime, existing.startTime, existing.endTime)
        );
        if (hasConflict) {
          throw new BookingConflictError(
            "Den valgte tid er desværre ikke længere ledig. Vælg venligst en anden tid."
          );
        }

        const calendarBlocks = await tx.calendarBlock.findMany({
          where: {
            date: input.date,
            status: "aktiv",
            OR: [{ kind: "luk" }, { closedByOwner: true }],
          },
        });
        const hitsCalendarPlan = calendarBlocks.some((block) =>
          rangesOverlap(input.startTime, endTime, block.startTime, block.endTime)
        );
        if (hitsCalendarPlan) {
          throw new BookingConflictError(
            "Den valgte tid er desværre ikke længere ledig. Vælg venligst en anden tid."
          );
        }

        const windows = await tx.availabilityWindow.findMany({
          where: { date: input.date },
        });
        const isWithinOpenWindow = windows.some(
          (window) => window.startTime <= input.startTime && window.endTime >= endTime
        );
        if (!isWithinOpenWindow) {
          throw new BookingConflictError(
            "Den valgte tid ligger uden for åbningstiden. Vælg venligst en anden tid."
          );
        }

        return tx.booking.create({
          data: {
            date: input.date,
            startTime: input.startTime,
            endTime,
            serviceId: service.id,
            serviceName: service.name,
            priceKr: service.priceKr,
            durationMin: service.durationMinutes,
            customerName,
            customerPhone,
            customerEmail,
            message: input.message?.trim() || null,
            imageUrl,
          },
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );

    // Sender bekræftelses-mailen til kunden efter bookingen er gemt i
    // databasen. Fejler afsendelsen (fx pga. manglende RESEND_API_KEY), skal
    // det ikke vælte selve bookingen - kunden har stadig fået sin tid.
    if (booking.customerEmail) {
      await sendBookingConfirmationEmail({
        customerName: booking.customerName,
        customerEmail: booking.customerEmail,
        serviceName: booking.serviceName,
        date: booking.date,
        startTime: booking.startTime,
        endTime: booking.endTime,
        priceKr: booking.priceKr,
      });
    }

    // Sender også en notifikations-mail til dig selv (EMAIL_CONFIG.ownerEmail),
    // så du får besked med det samme når en kunde booker en tid.
    await sendOwnerBookingNotificationEmail({
      customerName: booking.customerName,
      customerEmail: booking.customerEmail,
      customerPhone: booking.customerPhone,
      serviceName: booking.serviceName,
      date: booking.date,
      startTime: booking.startTime,
      endTime: booking.endTime,
      priceKr: booking.priceKr,
    });

    return {
      success: true,
      booking: {
        date: booking.date,
        startTime: booking.startTime,
        endTime: booking.endTime,
        serviceName: booking.serviceName,
        priceKr: booking.priceKr,
      },
    };
  } catch (error) {
    if (error instanceof BookingConflictError) {
      return { success: false, error: error.message };
    }
    // P2034: Prisma-fejlkode for at en "serializable" transaktion løb ind i en
    // konflikt med en anden samtidig transaktion (dvs. en anden kunde booker
    // helt samme tidspunkt i samme øjeblik).
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      return {
        success: false,
        error: "Den valgte tid blev lige booket af en anden. Vælg venligst en anden tid.",
      };
    }
    throw error;
  }
}
