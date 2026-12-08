import { Resend } from "resend";
import { CONTACT_INFO, EMAIL_CONFIG, SITE_URL } from "@/lib/site-config";

// Denne fil sender bekræftelses- og påmindelses-mails via Resend.
// Al tekst i emails herunder kan roligt rettes - det er almindelig dansk tekst
// (ikke kode), så du kan ændre ordlyden når som helst.
//
// For at mails rent faktisk bliver sendt, skal miljøvariablen RESEND_API_KEY
// være sat i Vercel (Settings -> Environment Variables). Mangler den, logges
// blot en fejl i Vercels logs, og resten af booking-flowet fortsætter som
// normalt (kunden kan stadig booke, selvom mailen ikke kunne sendes).
const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;

export type BookingEmailInput = {
  customerName: string;
  customerEmail: string;
  customerPhone?: string;
  serviceName: string;
  date: string;
  startTime: string;
  endTime: string;
  priceKr: number;
};

// Fælles bund-tekst med kontaktoplysninger, brugt i begge mails herunder.
function contactFooterHtml(): string {
  return `
    <p style="margin-top:24px;font-size:14px;color:#6b6b6b;">
      Spørgsmål? Kontakt mig på Instagram
      <a href="${CONTACT_INFO.instagramUrl}" style="color:#a8677d;">${CONTACT_INFO.instagramHandle}</a>${
        CONTACT_INFO.phoneNumber ? ` eller SMS/ring på ${CONTACT_INFO.phoneNumber}` : ""
      }.
    </p>
  `;
}

// Fælles ramme/design omkring alle emails.
function wrapEmailHtml(titleText: string, bodyHtml: string): string {
  return `
    <div style="font-family:Georgia,serif;max-width:480px;margin:0 auto;padding:24px;background:#fdf8f3;border-radius:16px;">
      <h1 style="font-size:22px;color:#3a2e2e;margin-bottom:16px;">${titleText}</h1>
      ${bodyHtml}
    </div>
  `;
}

// Sendes lige efter en kunde har booket en tid.
export async function sendBookingConfirmationEmail(booking: BookingEmailInput): Promise<void> {
  if (!resend) {
    console.error("RESEND_API_KEY mangler - bekræftelses-mail blev ikke sendt.");
    return;
  }

  // ---- Ret gerne emne-linjen og teksten herunder ----
  const subject = `Din tid hos Zoega Nails er bekræftet - ${booking.date} kl. ${booking.startTime}`;

  const bodyHtml = `
    <p style="font-size:16px;color:#3a2e2e;">Hej ${booking.customerName},</p>
    <p style="font-size:16px;color:#3a2e2e;">Din tid er booket! Her er detaljerne:</p>
    <div style="background:#ffffff;border:1px solid #e7ddd3;border-radius:12px;padding:16px;margin:16px 0;">
      <p style="margin:0;font-size:16px;color:#3a2e2e;"><strong>${booking.serviceName}</strong></p>
      <p style="margin:4px 0 0;font-size:15px;color:#6b6b6b;">${booking.date} kl. ${booking.startTime}–${booking.endTime}</p>
      <p style="margin:4px 0 0;font-size:15px;color:#6b6b6b;">${booking.priceKr} kr. - betales ved fremmøde</p>
    </div>
    ${contactFooterHtml()}
  `;
  // ---- Slut på tekst der kan rettes ----

  try {
    await resend.emails.send({
      from: `${EMAIL_CONFIG.fromName} <${EMAIL_CONFIG.fromEmail}>`,
      to: booking.customerEmail,
      subject,
      html: wrapEmailHtml("Din tid er booket! ✓", bodyHtml),
    });
  } catch (error) {
    console.error("Kunne ikke sende bekræftelses-mail:", error);
  }
}

// Sendes til dig selv (EMAIL_CONFIG.ownerEmail), hver gang en kunde booker en
// tid, så du får besked med det samme uden at skulle tjekke admin-siden.
export async function sendOwnerBookingNotificationEmail(booking: BookingEmailInput): Promise<void> {
  if (!resend) {
    console.error("RESEND_API_KEY mangler - notifikations-mail til dig blev ikke sendt.");
    return;
  }

  const subject = `Ny booking: ${booking.customerName} - ${booking.date} kl. ${booking.startTime}`;

  const bodyHtml = `
    <p style="font-size:16px;color:#3a2e2e;">Du har fået en ny booking:</p>
    <div style="background:#ffffff;border:1px solid #e7ddd3;border-radius:12px;padding:16px;margin:16px 0;">
      <p style="margin:0;font-size:16px;color:#3a2e2e;"><strong>${booking.serviceName}</strong></p>
      <p style="margin:4px 0 0;font-size:15px;color:#6b6b6b;">${booking.date} kl. ${booking.startTime}–${booking.endTime}</p>
      <p style="margin:4px 0 0;font-size:15px;color:#6b6b6b;">${booking.priceKr} kr.</p>
    </div>
    <p style="font-size:15px;color:#3a2e2e;">
      <strong>Kunde:</strong> ${booking.customerName}<br/>
      <strong>Telefon:</strong> ${booking.customerPhone ?? "(ikke oplyst)"}<br/>
      <strong>Email:</strong> ${booking.customerEmail || "(ikke oplyst)"}
    </p>
  `;

  try {
    await resend.emails.send({
      from: `${EMAIL_CONFIG.fromName} <${EMAIL_CONFIG.fromEmail}>`,
      to: EMAIL_CONFIG.ownerEmail,
      subject,
      html: wrapEmailHtml("Ny booking! 💅", bodyHtml),
    });
  } catch (error) {
    console.error("Kunne ikke sende notifikations-mail til dig:", error);
  }
}

// Sendes ca. 24 timer før en booking, af cron-jobbet i app/api/cron/reminders.
export async function sendBookingReminderEmail(booking: BookingEmailInput): Promise<void> {
  if (!resend) {
    console.error("RESEND_API_KEY mangler - påmindelses-mail blev ikke sendt.");
    return;
  }

  // ---- Ret gerne emne-linjen og teksten herunder ----
  const subject = `Påmindelse: Din tid hos Zoega Nails er i morgen kl. ${booking.startTime}`;

  const bodyHtml = `
    <p style="font-size:16px;color:#3a2e2e;">Hej ${booking.customerName},</p>
    <p style="font-size:16px;color:#3a2e2e;">Bare en lille påmindelse om din kommende tid:</p>
    <div style="background:#ffffff;border:1px solid #e7ddd3;border-radius:12px;padding:16px;margin:16px 0;">
      <p style="margin:0;font-size:16px;color:#3a2e2e;"><strong>${booking.serviceName}</strong></p>
      <p style="margin:4px 0 0;font-size:15px;color:#6b6b6b;">${booking.date} kl. ${booking.startTime}–${booking.endTime}</p>
      <p style="margin:4px 0 0;font-size:15px;color:#6b6b6b;">${booking.priceKr} kr. - betales ved fremmøde</p>
    </div>
    <p style="font-size:15px;color:#3a2e2e;">Vi glæder os til at se dig!</p>
    ${contactFooterHtml()}
  `;
  // ---- Slut på tekst der kan rettes ----

  try {
    await resend.emails.send({
      from: `${EMAIL_CONFIG.fromName} <${EMAIL_CONFIG.fromEmail}>`,
      to: booking.customerEmail,
      subject,
      html: wrapEmailHtml("Påmindelse om din tid 💅", bodyHtml),
    });
  } catch (error) {
    console.error("Kunne ikke sende påmindelses-mail:", error);
  }
}

export type TimeRequestEmailInput = BookingEmailInput & {
  message?: string | null;
  imageUrl?: string | null;
};

// Gør tekst som kunden selv har skrevet sikker at vise i en mail.
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Sendes til dig selv (EMAIL_CONFIG.ownerEmail), når en kunde bruger
// "Foreslå en tid". Tiden er IKKE booket endnu - du bekræfter/afslår i admin.
export async function sendOwnerTimeRequestEmail(request: TimeRequestEmailInput): Promise<void> {
  if (!resend) {
    console.error("RESEND_API_KEY mangler - mail om ny tidsanmodning blev ikke sendt.");
    return;
  }

  const name = escapeHtml(request.customerName);
  const subject = `Ny tidsanmodning – ${request.customerName}, ${request.date} kl. ${request.startTime}`;
  const adminUrl = `${SITE_URL}/admin`;

  const bodyHtml = `
    <p style="font-size:16px;color:#3a2e2e;">En kunde har foreslået en tid. Den er <strong>ikke booket</strong> endnu - bekræft eller afslå den i admin.</p>
    <div style="background:#ffffff;border:1px solid #e7ddd3;border-radius:12px;padding:16px;margin:16px 0;">
      <p style="margin:0;font-size:16px;color:#3a2e2e;"><strong>${escapeHtml(request.serviceName)}</strong></p>
      <p style="margin:4px 0 0;font-size:15px;color:#6b6b6b;">Ønsket tid: ${request.date} kl. ${request.startTime}–${request.endTime}</p>
      <p style="margin:4px 0 0;font-size:15px;color:#6b6b6b;">${request.priceKr} kr.</p>
    </div>
    <p style="font-size:15px;color:#3a2e2e;">
      <strong>Kunde:</strong> ${name}<br/>
      <strong>Telefon/Insta:</strong> ${escapeHtml(request.customerPhone ?? "") || "(ikke oplyst)"}<br/>
      <strong>Email:</strong> ${escapeHtml(request.customerEmail) || "(ikke oplyst)"}
    </p>
    ${
      request.message
        ? `<p style="font-size:15px;color:#3a2e2e;"><strong>Besked:</strong><br/><em>${escapeHtml(request.message)}</em></p>`
        : ""
    }
    ${
      request.imageUrl
        ? `<p style="font-size:15px;"><a href="${escapeHtml(request.imageUrl)}" style="color:#a8677d;">Se billede af ønsket design</a></p>`
        : ""
    }
    <p style="margin-top:24px;">
      <a href="${adminUrl}" style="display:inline-block;background:#c96f5a;color:#ffffff;text-decoration:none;padding:12px 24px;border-radius:999px;font-family:Arial,sans-serif;font-size:15px;">Åbn admin</a>
    </p>
  `;

  try {
    await resend.emails.send({
      from: `${EMAIL_CONFIG.fromName} <${EMAIL_CONFIG.fromEmail}>`,
      to: EMAIL_CONFIG.ownerEmail,
      subject,
      html: wrapEmailHtml("Ny tidsanmodning 🗓️", bodyHtml),
    });
  } catch (error) {
    console.error("Kunne ikke sende mail om ny tidsanmodning:", error);
  }
}

// -----------------------------------------------------------------------
// Mails fra kalender-synken (lib/calendar-sync.ts). Sendes kun til dig.
// -----------------------------------------------------------------------
type CalendarBlockMailInfo = {
  calendar: string;
  title: string;
  date: string;
  startTime: string;
  endTime: string;
};

type BookingMailInfo = { customerName: string; serviceName: string; startTime: string; endTime: string };

function formatDanishDate(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Intl.DateTimeFormat("da-DK", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

function blockTimeText(block: CalendarBlockMailInfo): string {
  if (block.startTime === "00:00" && block.endTime === "24:00") return "hele dagen";
  return `kl. ${block.startTime}–${block.endTime === "24:00" ? "midnat" : block.endTime}`;
}

function blockCardHtml(block: CalendarBlockMailInfo): string {
  return `
    <div style="background:#ffffff;border:1px solid #e7ddd3;border-radius:12px;padding:16px;margin:16px 0;">
      <p style="margin:0;font-size:16px;color:#3a2e2e;"><strong>${escapeHtml(block.title)}</strong></p>
      <p style="margin:4px 0 0;font-size:15px;color:#6b6b6b;">${formatDanishDate(block.date)}, ${blockTimeText(block)}</p>
      <p style="margin:4px 0 0;font-size:13px;color:#6b6b6b;">Kalender: ${escapeHtml(block.calendar)}</p>
    </div>
  `;
}

function bookingWarningHtml(bookings: BookingMailInfo[]): string {
  if (bookings.length === 0) return "";
  const list = bookings
    .map((b) => `${escapeHtml(b.customerName)} – ${escapeHtml(b.serviceName)}, kl. ${b.startTime}–${b.endTime}`)
    .join("<br/>");
  return `
    <div style="background:#fff3f0;border:1px solid #e8a798;border-radius:12px;padding:16px;margin:16px 0;">
      <p style="margin:0;font-size:15px;color:#8a2c1b;"><strong>⚠️ OBS: Du har allerede en kunde booket i det tidsrum:</strong></p>
      <p style="margin:8px 0 0;font-size:15px;color:#3a2e2e;">${list}</p>
      <p style="margin:8px 0 0;font-size:14px;color:#3a2e2e;">Bookingen er ikke aflyst - kontakt kunden, hvis tiden skal flyttes.</p>
    </div>
  `;
}

async function sendOwnerMail(subject: string, title: string, bodyHtml: string): Promise<void> {
  if (!resend) {
    console.error("RESEND_API_KEY mangler - kalender-mail blev ikke sendt.");
    return;
  }
  try {
    await resend.emails.send({
      from: `${EMAIL_CONFIG.fromName} <${EMAIL_CONFIG.fromEmail}>`,
      to: EMAIL_CONFIG.ownerEmail,
      subject,
      html: wrapEmailHtml(title, bodyHtml),
    });
  } catch (error) {
    console.error("Kunne ikke sende kalender-mail:", error);
  }
}

// En plan fra "Sophie arbejde" eller en "S:"-plan har lukket en tid.
export async function sendCalendarBlockClosedEmail(
  block: CalendarBlockMailInfo,
  bookings: BookingMailInfo[]
): Promise<void> {
  const subject = `${bookings.length > 0 ? "⚠️ " : ""}Tid lukket: ${formatDanishDate(block.date)} – ${block.title}`;
  const bodyHtml = `
    <p style="font-size:16px;color:#3a2e2e;">Der er kommet en plan i din kalender, så kunder kan ikke længere booke i dette tidsrum:</p>
    ${blockCardHtml(block)}
    ${bookingWarningHtml(bookings)}
    <p style="font-size:14px;color:#6b6b6b;">Sletter du planen i kalenderen igen, åbner tiden automatisk, og du får besked.</p>
  `;
  await sendOwnerMail(subject, "Tid lukket 🔒", bodyHtml);
}

// En "Familie"-plan uden bogstav (fx "Juleaften") - du bestemmer selv.
export async function sendCalendarBlockQuestionEmail(
  block: CalendarBlockMailInfo,
  bookings: BookingMailInfo[],
  closeUrl: string
): Promise<void> {
  const subject = `Skal tiden lukkes? ${formatDanishDate(block.date)} – ${block.title}`;
  const bodyHtml = `
    <p style="font-size:16px;color:#3a2e2e;">Der ligger en familieplan oven i dine ledige tider. Tiden er <strong>stadig åben</strong> for kunder, indtil du lukker den:</p>
    ${blockCardHtml(block)}
    ${bookingWarningHtml(bookings)}
    <p style="margin-top:24px;">
      <a href="${closeUrl}" style="display:inline-block;background:#171717;color:#ffffff;text-decoration:none;padding:12px 24px;border-radius:999px;font-family:Arial,sans-serif;font-size:15px;">Luk tiden</a>
    </p>
    <p style="font-size:14px;color:#6b6b6b;">Gælder planen ikke dig, skal du ikke gøre noget.</p>
  `;
  await sendOwnerMail(subject, "Skal tiden lukkes? 🗓️", bodyHtml);
}

// En plan, der havde lukket en tid, er slettet/flyttet i kalenderen.
export async function sendCalendarBlockReopenedEmail(block: CalendarBlockMailInfo): Promise<void> {
  const subject = `Tid åben igen: ${formatDanishDate(block.date)} – ${block.title}`;
  const bodyHtml = `
    <p style="font-size:16px;color:#3a2e2e;">Planen er væk fra din kalender, så tiden kan bookes igen:</p>
    ${blockCardHtml(block)}
  `;
  await sendOwnerMail(subject, "Tid åben igen ✨", bodyHtml);
}
