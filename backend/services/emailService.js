/**
 * Zinnia 2026 — Official Participant Email & QR Dispatch Service
 */

import '../config/env.js';
import nodemailer from 'nodemailer';
import QRCode from 'qrcode';
import { generateSignedQrPayloadForMember } from '../utils/qrSigning.js';

export const SMTP_HOST = process.env.SMTP_HOST || 'smtp.gmail.com';
export const SMTP_PORT = Number.parseInt(process.env.SMTP_PORT || '587', 10);
export const SMTP_USER = (process.env.SMTP_USER || '').trim();
export const SMTP_PASS = (process.env.SMTP_PASS || process.env.SMTP_PASSWORD || '')
  .replace(/\s+/g, '')
  .trim();
export const SMTP_FROM = process.env.SMTP_FROM || 'Zinnia 2026 <zinnia2026@gcee.ac.in>';

export const APP_BASE_URL = (process.env.APP_BASE_URL || 'http://localhost:5173').replace(/\/+$/, '');
export const PARTICIPANTS_WHATSAPP_GROUP_URL = (
  process.env.WHATSAPP_GROUP_URL ||
  'https://chat.whatsapp.com/DthX9rMcTk9BgLh3gQOHx6?s=sw&p=a&mlu=0&ilr=4'
).trim();

export class RecipientRefused extends Error {
  constructor(recipient) {
    super(recipient);
    this.name = 'RecipientRefused';
    this.recipient = recipient;
  }
}

function smtpUnconfigured() {
  return !SMTP_USER || !SMTP_PASS || SMTP_USER.startsWith('your_');
}

function createTransport({ pooled = false } = {}) {
  return nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: SMTP_PORT === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
    pool: pooled,
    maxConnections: pooled ? 4 : 1,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 15000,
  });
}

let _invitePool = null;
function getInvitePool() {
  if (!_invitePool) {
    _invitePool = createTransport({ pooled: true });
  }
  return _invitePool;
}

export async function generateQrPngBytes(data) {
  try {
    return await QRCode.toBuffer(String(data), {
      type: 'png',
      errorCorrectionLevel: 'M',
      margin: 2,
      scale: 10,
      color: { dark: '#08090A', light: '#ffffff' },
    });
  } catch (e) {
    throw new Error(
      `Local QR Code generation failed: ${e?.message || e}. No insecure third-party fallback allowed.`,
      { cause: e }
    );
  }
}

export async function generateQrBase64(data) {
  const pngBytes = await generateQrPngBytes(data);
  return pngBytes.toString('base64');
}

function htmlEscape(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}

export function generatePassportEmailHtml(
  member,
  team,
  registeredEvents,
  qrCidOrUrl,
  passportLink
) {
  const memberName = member.name || 'Participant';
  const teamId = team.team_id || '';
  const teamName = team.team_name || 'Team';
  const college = team.college || 'GCE Erode';
  const isLeader = Boolean(member.is_leader);
  const foodPref = (member.food_preference || 'VEG').toUpperCase();
  const isVeg = foodPref !== 'NON_VEG';

  let eventsHtml = '';
  if (registeredEvents && registeredEvents.length > 0) {
    for (const ev of registeredEvents) {
      const evObj = ev.events && typeof ev.events === 'object' ? ev.events : ev;
      const evTitle = evObj.mission_name || evObj.title || evObj.name || 'Symposium Event';
      const evCategory = String(evObj.category || 'Track').toUpperCase();
      const evVenue = evObj.venue || 'Main Campus';
      const evTime = evObj.schedule_time || 'Event Day — 10:00 AM';

      eventsHtml += `
            <tr style="border-bottom: 1px solid #1f242d;">
                <td style="padding: 12px 8px; font-weight: 700; color: #EEEEEA; font-size: 13px;">
                    ${evTitle}
                    <div style="font-size: 11px; color: #0FA9C6; font-weight: 500; margin-top: 2px;">${evCategory}</div>
                </td>
                <td style="padding: 12px 8px; color: #B8B8B2; font-size: 12px;">${evVenue}</td>
                <td style="padding: 12px 8px; color: #E5BD00; font-size: 12px; font-family: monospace; font-weight: 600;">${evTime}</td>
            </tr>
            `;
    }
  } else {
    eventsHtml = `
        <tr>
            <td colspan="3" style="padding: 14px; text-align: center; color: #B8B8B2; font-size: 13px;">
                Registered for General Symposium Access & Technical Tracks
            </td>
        </tr>
        `;
  }

  let qrImgSrc;
  if (qrCidOrUrl.startsWith('cid:') || qrCidOrUrl.startsWith('data:')) {
    qrImgSrc = qrCidOrUrl;
  } else {
    qrImgSrc = `data:image/png;base64,${qrCidOrUrl}`;
  }

  const foodBadgeColor = isVeg ? '#10B981' : '#EF4444';
  const foodBadgeBg = isVeg ? '#064E3B' : '#7F1D1D';
  const foodText = isVeg ? '🌱 VEG MEAL INCLUDED' : '🍗 NON-VEG MEAL INCLUDED';

  return `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Zinnia 2026 Official Digital Passport</title>
    </head>
    <body style="margin: 0; padding: 0; background-color: #08090A; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #EEEEEA;">
      <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #08090A; padding: 30px 10px;">
        <tr>
          <td align="center">
            <table width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 580px; background-color: #111214; border: 2px solid #23262D; border-radius: 16px; overflow: hidden; box-shadow: 0 12px 30px rgba(0, 0, 0, 0.8);">
              <tr>
                <td style="background: linear-gradient(135deg, #0FA9C6 0%, #1570EF 100%); padding: 26px 20px; text-align: center;">
                  <div style="font-size: 11px; letter-spacing: 2px; text-transform: uppercase; color: #08090A; font-weight: 900; margin-bottom: 6px; background-color: #E5BD00; display: inline-block; padding: 3px 10px; border-radius: 4px;">
                    NATIONAL LEVEL TECHNICAL SYMPOSIUM
                  </div>
                  <h1 style="margin: 4px 0 0 0; font-size: 28px; font-weight: 900; color: #FFFFFF; letter-spacing: 1px;">
                    ZINNIA 2026
                  </h1>
                  <p style="margin: 6px 0 0 0; font-size: 13px; color: #EEEEEA; font-weight: 500;">
                    Government College of Engineering, Erode
                  </p>
                </td>
              </tr>
              <tr>
                <td style="padding: 24px 20px 12px 20px;">
                  <p style="margin: 0 0 8px 0; font-size: 16px; color: #EEEEEA;">
                    Hello <strong style="color: #E5BD00;">${memberName}</strong>,
                  </p>
                  <p style="margin: 0 0 16px 0; font-size: 13px; color: #B8B8B2; line-height: 1.5;">
                    Your squad registration for <strong>Zinnia 2026</strong> has been verified and approved by the symposium treasurer! Below is your official personal Digital Gate & Event Passport.
                  </p>
                  <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #08090A; border: 2px solid #0FA9C6; border-radius: 12px; margin-bottom: 20px; text-align: center;">
                    <tr>
                      <td style="padding: 20px 16px;">
                        <div style="font-size: 11px; font-family: monospace; color: #0FA9C6; font-weight: 700; text-transform: uppercase; letter-spacing: 1.5px; margin-bottom: 12px;">
                          OFFICIAL SCANNER CREDENTIAL
                        </div>
                        <div style="display: inline-block; background-color: #ffffff; padding: 12px; border-radius: 12px;">
                          <img src="${qrImgSrc}" alt="Attendee Passport QR" width="220" height="220" style="display: block; width: 220px; height: 220px;" />
                        </div>
                        <div style="margin-top: 14px;">
                          <div style="font-size: 16px; font-weight: 800; color: #EEEEEA; text-transform: uppercase;">
                            ${memberName} ${isLeader ? '(LEADER)' : ''}
                          </div>
                          <div style="font-size: 12px; font-family: monospace; color: #E5BD00; margin-top: 4px;">
                            TEAM: ${teamName} &bull; ID: ${teamId}
                          </div>
                          <div style="font-size: 11px; color: #B8B8B2; margin-top: 2px;">
                            ${college}
                          </div>
                        </div>
                        <div style="margin-top: 14px; display: inline-block; background-color: ${foodBadgeBg}; color: ${foodBadgeColor}; border: 1px solid ${foodBadgeColor}; padding: 6px 14px; border-radius: 20px; font-size: 11px; font-weight: 800; font-family: monospace; text-transform: uppercase;">
                          ${foodText}
                        </div>
                      </td>
                    </tr>
                  </table>
                  <div style="margin-bottom: 20px;">
                    <div style="font-size: 12px; font-family: monospace; color: #0FA9C6; font-weight: 700; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 8px;">
                      REGISTERED COMPETITION TRACKS
                    </div>
                    <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #08090A; border: 1px solid #23262D; border-radius: 8px;">
                      <thead>
                        <tr style="border-bottom: 1px solid #23262D; background-color: #17181C;">
                          <th align="left" style="padding: 8px; font-size: 10px; font-family: monospace; color: #B8B8B2; text-transform: uppercase;">TRACK</th>
                          <th align="left" style="padding: 8px; font-size: 10px; font-family: monospace; color: #B8B8B2; text-transform: uppercase;">VENUE</th>
                          <th align="left" style="padding: 8px; font-size: 10px; font-family: monospace; color: #B8B8B2; text-transform: uppercase;">TIME</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${eventsHtml}
                      </tbody>
                    </table>
                  </div>
                  <div style="background-color: #17181C; border-left: 3px solid #E5BD00; padding: 12px 14px; border-radius: 4px; margin-bottom: 20px;">
                    <div style="font-size: 11px; font-weight: 700; color: #E5BD00; text-transform: uppercase; margin-bottom: 4px;">
                      IMPORTANT SYMPOSIUM INSTRUCTIONS
                    </div>
                    <ul style="margin: 0; padding-left: 18px; font-size: 11px; color: #B8B8B2; line-height: 1.6;">
                      <li>Present this QR at the Main Reception Desk for campus admission.</li>
                      <li>Present the same QR at your designated event venue to check in for competition.</li>
                      <li>Scan this QR at the dining hall to claim your refreshment/lunch token.</li>
                    </ul>
                  </div>
                  <div style="text-align: center; margin-bottom: 20px;">
                    <a href="${passportLink}" style="display: inline-block; background-color: #0FA9C6; color: #08090A; font-weight: 800; font-size: 13px; text-decoration: none; padding: 12px 24px; border-radius: 8px; text-transform: uppercase; font-family: monospace;">
                      OPEN LIVE DIGITAL PASSPORT &rarr;
                    </a>
                  </div>
                </td>
              </tr>
              <tr>
                <td style="background-color: #08090A; padding: 16px 20px; text-align: center; border-top: 1px solid #23262D;">
                  <p style="margin: 0; font-size: 10px; color: #71717A; font-family: monospace;">
                    ZINNIA 2026 &bull; Department of Computer Science and Engineering<br/>
                    Government College of Engineering, Erode &bull; Support: zinnia2026@gcee.ac.in
                  </p>
                </td>
              </tr>
            </table>
          </td>
        </tr>
      </table>
    </body>
    </html>
    `;
}

export async function sendParticipantPassportEmail({
  member,
  team,
  registered_events = [],
  app_base_url = '',
  force_resend = false,
}) {
  const recipientEmail = (member.email || '').trim();
  if (!recipientEmail) {
    return {
      success: false,
      status: 'SKIPPED_NO_EMAIL',
      error: 'No email address found for participant.',
    };
  }

  if (member.passport_sent_at && !force_resend) {
    return {
      success: true,
      status: 'SKIPPED_ALREADY_SENT',
      message: `Passport email already dispatched at ${member.passport_sent_at}.`,
    };
  }

  const qrPayloadStr = generateSignedQrPayloadForMember(member, registered_events);
  const pngBytes = await generateQrPngBytes(qrPayloadStr);
  const base = (app_base_url || APP_BASE_URL).replace(/\/+$/, '');
  const passportLink = `${base}/passport?token=${member.passport_token || member.id}`;

  const eventsText = (registered_events || [])
    .map((ev) => {
      const obj = ev.events || ev;
      return `- ${obj.mission_name || 'Event'} (${obj.venue || 'Venue'} @ ${obj.schedule_time || '10:00 AM'})`;
    })
    .join('\n');

  const textContent = `
ZINNIA 2026 — OFFICIAL DIGITAL PASSPORT
Government College of Engineering, Erode

Hello ${member.name},

Your squad registration has been verified!
Team: ${team.team_name} (${team.team_id})
Food Preference: ${member.food_preference || 'VEG'}

Your Registered Events:
${eventsText || 'General Symposium Access'}

View your digital pass online:
${passportLink}

Please present your QR pass at the entrance gate and event venues.
    `;

  const htmlContent = generatePassportEmailHtml(
    member,
    team,
    registered_events,
    'cid:passport_qr',
    passportLink
  );

  if (smtpUnconfigured()) {
    const simulationAllowed =
      (process.env.ALLOW_EMAIL_SIMULATION || 'false').toLowerCase() === 'true';
    const message = `SMTP is not configured (SMTP_USER/SMTP_PASS missing or placeholder). No email was sent to ${recipientEmail}.`;
    if (simulationAllowed) {
      console.log(`[Email Sim] ${message} ALLOW_EMAIL_SIMULATION is on — reporting as simulated.`);
      return {
        success: false,
        status: 'SIMULATED_NOT_SENT',
        recipient: recipientEmail,
        error: message,
        message: 'Development simulation — nothing was delivered.',
      };
    }
    console.log(`[SMTP Error] ${message}`);
    return { success: false, status: 'FAILED', recipient: recipientEmail, error: message };
  }

  try {
    const transport = createTransport();
    await transport.sendMail({
      from: SMTP_FROM,
      to: recipientEmail,
      subject: `🎟️ Official Zinnia 2026 Digital Passport — ${member.name || 'Participant'} (${team.team_id || ''})`,
      text: textContent,
      html: htmlContent,
      attachments: [
        {
          filename: 'passport_qr.png',
          content: pngBytes,
          contentType: 'image/png',
          cid: 'passport_qr',
          contentDisposition: 'inline',
        },
      ],
    });
    return { success: true, status: 'SENT', recipient: recipientEmail };
  } catch (e) {
    console.log(`[SMTP Error] Failed to deliver passport to ${recipientEmail}: ${e?.message || e}`);
    return {
      success: false,
      status: 'FAILED',
      error: String(e?.message || e),
      recipient: recipientEmail,
    };
  }
}

export function generatePaymentRejectedEmailHtml(member, team, reason, resubmitUrl) {
  const memberName = member.name || 'Participant';
  const teamId = team.team_id || '';
  const teamName = team.team_name || 'Team';
  const utrNumber = team.utr_number || 'Not Recorded';
  const expectedAmount = team.expected_amount || 250;

  return `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Zinnia 2026 — Payment Verification Update</title>
    </head>
    <body style="margin: 0; padding: 0; background-color: #08090A; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #EEEEEA;">
      <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #08090A; padding: 30px 10px;">
        <tr>
          <td align="center">
            <table width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 580px; background-color: #111214; border: 2px solid #23262D; border-radius: 16px; overflow: hidden; box-shadow: 0 12px 30px rgba(0, 0, 0, 0.8);">
              <tr>
                <td style="background: linear-gradient(135deg, #1F242D 0%, #111214 100%); padding: 26px 20px; text-align: center; border-bottom: 2px solid #D51F55;">
                  <div style="font-size: 11px; letter-spacing: 2px; text-transform: uppercase; color: #FFFFFF; font-weight: 900; margin-bottom: 6px; background-color: #D51F55; display: inline-block; padding: 3px 10px; border-radius: 4px;">
                    PAYMENT VERIFICATION UPDATE
                  </div>
                  <h1 style="margin: 4px 0 0 0; font-size: 26px; font-weight: 900; color: #FFFFFF; letter-spacing: 1px;">
                    ZINNIA 2026
                  </h1>
                  <p style="margin: 6px 0 0 0; font-size: 13px; color: #B8B8B2; font-weight: 500;">
                    Government College of Engineering, Erode
                  </p>
                </td>
              </tr>
              <tr>
                <td style="padding: 24px 24px 12px 24px;">
                  <h2 style="margin: 0 0 8px 0; font-size: 18px; color: #FFFFFF; font-weight: 800;">
                    Hello ${memberName},
                  </h2>
                  <p style="margin: 0; font-size: 14px; line-height: 1.6; color: #B8B8B2;">
                    During the verification review for your team registration, the symposium treasurer was unable to verify the transaction reference provided.
                  </p>
                </td>
              </tr>
              <tr>
                <td style="padding: 0 24px 16px 24px;">
                  <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #08090A; border: 1px solid #23262D; border-radius: 12px; padding: 16px;">
                    <tr>
                      <td style="padding: 6px 8px; font-size: 12px; color: #B8B8B2; font-weight: 600;">Team Name &amp; ID:</td>
                      <td style="padding: 6px 8px; font-size: 12px; color: #FFFFFF; font-weight: 700; text-align: right;">${teamName} (${teamId})</td>
                    </tr>
                    <tr>
                      <td style="padding: 6px 8px; font-size: 12px; color: #B8B8B2; font-weight: 600;">Submitted Transaction ID:</td>
                      <td style="padding: 6px 8px; font-size: 12px; color: #E5BD00; font-family: monospace; font-weight: 700; text-align: right;">${utrNumber}</td>
                    </tr>
                    <tr>
                      <td style="padding: 6px 8px; font-size: 12px; color: #B8B8B2; font-weight: 600;">Registration Fee Expected:</td>
                      <td style="padding: 6px 8px; font-size: 12px; color: #0FA9C6; font-weight: 700; text-align: right;">₹${expectedAmount}</td>
                    </tr>
                  </table>
                </td>
              </tr>
              <tr>
                <td style="padding: 0 24px 20px 24px;">
                  <div style="background-color: rgba(213, 31, 85, 0.08); border-left: 4px solid #D51F55; border-radius: 4px; padding: 14px 16px;">
                    <div style="font-size: 11px; font-weight: 800; color: #D51F55; text-transform: uppercase; margin-bottom: 4px; letter-spacing: 1px;">
                      Treasurer Note / Reason:
                    </div>
                    <div style="font-size: 13px; color: #EEEEEA; line-height: 1.5; font-weight: 500;">
                      ${reason || 'The transaction ID could not be matched with incoming banking records.'}
                    </div>
                  </div>
                </td>
              </tr>
              <tr>
                <td style="padding: 0 24px 24px 24px; text-align: center;">
                  <p style="margin: 0 0 16px 0; font-size: 13px; color: #B8B8B2; line-height: 1.5;">
                    This usually happens if a digit was mistyped or the transfer was not received. You can easily submit a corrected transaction reference number using the secure link below:
                  </p>
                  <a href="${resubmitUrl}" style="display: inline-block; background-color: #E5BD00; color: #090A0B; font-size: 13px; font-weight: 900; text-transform: uppercase; letter-spacing: 1px; padding: 14px 28px; border-radius: 10px; text-decoration: none; box-shadow: 0 4px 12px rgba(229, 189, 0, 0.3);">
                    Submit Corrected Transaction ID &rarr;
                  </a>
                </td>
              </tr>
              <tr>
                <td style="background-color: #08090A; padding: 20px 24px; border-top: 1px solid #1F242D; font-size: 11px; color: #71767B; line-height: 1.5; text-align: center;">
                  <p style="margin: 0 0 6px 0;">
                    Need assistance? Reply directly to this email or reach the symposium coordination team at <a href="mailto:zinnia2026@gcee.ac.in" style="color: #0FA9C6; text-decoration: none;">zinnia2026@gcee.ac.in</a>.
                  </p>
                  <p style="margin: 0;">
                    Zinnia 2026 &bull; Department of Computer Science &amp; Engineering &bull; GCE Erode
                  </p>
                </td>
              </tr>
            </table>
          </td>
        </tr>
      </table>
    </body>
    </html>
    `;
}

export async function sendPaymentRejectedEmail({ member, team, reason, resubmit_url }) {
  const recipientEmail = (member.email || '').trim();
  if (!recipientEmail) {
    return {
      success: false,
      status: 'SKIPPED_NO_EMAIL',
      error: 'No email address found for participant.',
    };
  }

  const teamId = team.team_id || '';
  const teamName = team.team_name || 'Team';
  const utrNumber = team.utr_number || 'Not Recorded';
  const expectedAmount = team.expected_amount || 250;

  const textContent = `
ZINNIA 2026 — PAYMENT VERIFICATION UPDATE
Government College of Engineering, Erode

Hello ${member.name || 'Participant'},

During the verification review for your team registration, the symposium treasurer was unable to verify the transaction reference provided.

Team Name & ID: ${teamName} (${teamId})
Submitted Transaction ID: ${utrNumber}
Registration Fee Expected: ₹${expectedAmount}

Treasurer Reason:
${reason || 'The transaction ID could not be matched with incoming banking records.'}

This usually happens if a digit was mistyped or the payment was not received. You can submit a corrected transaction reference number here:
${resubmit_url}

Need assistance? Contact the coordination team at zinnia2026@gcee.ac.in.
    `;

  const htmlContent = generatePaymentRejectedEmailHtml(member, team, reason, resubmit_url);

  if (smtpUnconfigured()) {
    const simulationAllowed =
      (process.env.ALLOW_EMAIL_SIMULATION || 'false').toLowerCase() === 'true';
    const message = `SMTP is not configured. Rejection email was not sent to ${recipientEmail}.`;
    if (simulationAllowed) {
      console.log(`[Email Sim] ${message}`);
      return {
        success: false,
        status: 'SIMULATED_NOT_SENT',
        recipient: recipientEmail,
        error: message,
      };
    }
    return { success: false, status: 'FAILED', recipient: recipientEmail, error: message };
  }

  try {
    const transport = createTransport();
    await transport.sendMail({
      from: SMTP_FROM,
      to: recipientEmail,
      subject: `Action Required: Payment Verification Update — ${teamName} (${teamId})`,
      text: textContent,
      html: htmlContent,
    });
    return { success: true, status: 'REJECTION_SENT', recipient: recipientEmail };
  } catch (e) {
    console.log(
      `[SMTP Error] Failed to deliver rejection email to ${recipientEmail}: ${e?.message || e}`
    );
    return {
      success: false,
      status: 'FAILED',
      error: String(e?.message || e),
      recipient: recipientEmail,
    };
  }
}

export function _stripTags(html) {
  let text = String(html || '');
  text = text.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '');
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n');
  text = text.replace(/<[^>]+>/g, '');
  text = text
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&bull;/g, '-')
    .replace(/&rarr;/g, '->');
  text = text.replace(/\n{3,}/g, '\n\n');
  return text
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .trim();
}

const _emailImpl = {
  sendSimpleEmail: _sendSimpleEmail,
  sendMasterQrEmail: _sendMasterQrEmail,
  sendJuniorInviteEmail: _sendJuniorInviteEmail,
};

export function __setEmailOverrides(patch) {
  Object.assign(_emailImpl, patch);
}

export function __resetEmailOverrides() {
  _emailImpl.sendSimpleEmail = _sendSimpleEmail;
  _emailImpl.sendMasterQrEmail = _sendMasterQrEmail;
  _emailImpl.sendJuniorInviteEmail = _sendJuniorInviteEmail;
}

export function sendSimpleEmail(to, subject, html, text = null) {
  return _emailImpl.sendSimpleEmail(to, subject, html, text);
}

export function sendMasterQrEmail(participant, opts = {}) {
  return _emailImpl.sendMasterQrEmail(participant, opts);
}

export function sendJuniorInviteEmail(junior) {
  return _emailImpl.sendJuniorInviteEmail(junior);
}

async function _sendSimpleEmail(to, subject, html, text = null) {
  const recipient = (to || '').trim();
  if (!recipient) {
    console.log('[SMTP Error] send_simple_email called with no recipient.');
    return false;
  }

  if (smtpUnconfigured()) {
    if ((process.env.ALLOW_EMAIL_SIMULATION || 'false').toLowerCase() === 'true') {
      console.log(`[Email Sim] SMTP not configured - would have sent '${subject}' to ${recipient}.`);
    } else {
      console.log(`[SMTP Error] SMTP not configured. '${subject}' not sent to ${recipient}.`);
    }
    return false;
  }

  try {
    const transport = createTransport();
    await transport.sendMail({
      from: SMTP_FROM,
      to: recipient,
      subject,
      text: text !== null ? text : _stripTags(html),
      html,
    });
    return true;
  } catch (e) {
    const code = e?.responseCode;
    const isRejected =
      e?.code === 'EENVELOPE' ||
      (Array.isArray(e?.rejected) && e.rejected.length > 0 && code >= 500) ||
      (typeof code === 'number' && code >= 550 && code < 560);
    if (isRejected) {
      console.log(`[SMTP] '${subject}' refused for ${recipient}: ${e?.message || e}`);
      throw new RecipientRefused(recipient);
    }
    console.log(`[SMTP Error] Failed to deliver '${subject}' to ${recipient}: ${e?.message || e}`);
    return false;
  }
}

export function generateMasterQrEmailHtml(
  name,
  userId,
  loginUrl,
  whatsappUrl,
  qrCid = 'cid:master_qr',
  onSpot = false
) {
  const loginLabel = onSpot ? 'LOG IN TO SEE YOUR EVENTS' : 'LOG IN &amp; PICK YOUR EVENTS';
  const closingTitle = onSpot ? 'REGISTERED AT THE DESK' : 'NOTHING LEFT TO DO';
  const closingText = onSpot
    ? 'Registration on the website has closed. To add or change an event, come back to the on-spot registration desk.'
    : 'Your place is secured. If you have not picked all your events yet you still can — the catalog stays open on your dashboard until each event closes.';

  return `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Your Zinnia 2026 UserID</title>
    </head>
    <body style="margin:0;padding:0;background-color:#08090A;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#EEEEEA;">
      <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color:#08090A;padding:30px 10px;">
        <tr><td align="center">
          <table width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#111214;border:2px solid #23262D;border-radius:16px;overflow:hidden;">
            <tr>
              <td style="background:linear-gradient(135deg,#0FA9C6 0%,#1570EF 100%);padding:24px 20px;text-align:center;">
                <div style="display:inline-block;background-color:#E5BD00;color:#08090A;font-size:11px;font-weight:900;letter-spacing:2px;text-transform:uppercase;padding:3px 10px;border-radius:4px;">
                  YOU ARE REGISTERED
                </div>
                <h1 style="margin:6px 0 0 0;font-size:28px;font-weight:900;color:#FFFFFF;letter-spacing:1px;">ZINNIA 2026</h1>
                <p style="margin:6px 0 0 0;font-size:13px;color:#EEEEEA;">Government College of Engineering, Erode</p>
              </td>
            </tr>
            <tr>
              <td style="padding:24px 20px 8px 20px;">
                <p style="margin:0 0 8px 0;font-size:16px;">Hello <strong style="color:#E5BD00;">${name}</strong>,</p>
                <p style="margin:0 0 18px 0;font-size:13px;color:#B8B8B2;line-height:1.5;">
                  Your payment has been verified and your registration is fully confirmed. Keep this
                  mail — your pass for the day is below.
                </p>
                <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color:#08090A;border:2px solid #E5BD00;border-radius:12px;text-align:center;">
                  <tr><td style="padding:18px 16px 6px 16px;">
                    <div style="font-size:11px;font-family:monospace;color:#B8B8B2;font-weight:700;letter-spacing:2px;text-transform:uppercase;">YOUR USERID</div>
                    <div style="font-size:34px;font-family:monospace;font-weight:900;color:#E5BD00;letter-spacing:3px;margin-top:6px;">${userId}</div>
                    <div style="font-size:11px;color:#B8B8B2;margin-top:6px;">This is how you log in, and how teammates add you to their team.</div>
                  </td></tr>
                  <tr><td style="padding:14px 16px 18px 16px;">
                    <div style="font-size:11px;font-family:monospace;color:#0FA9C6;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;margin-bottom:10px;">MASTER QR &bull; YOUR ID CARD</div>
                    <div style="display:inline-block;background-color:#ffffff;padding:12px;border-radius:12px;">
                      <img src="${qrCid}" alt="Master QR — ${userId}" width="200" height="200" style="display:block;width:200px;height:200px;" />
                    </div>
                    <div style="font-size:11px;color:#B8B8B2;margin-top:10px;line-height:1.5;">
                      Show this at the gate, at every event desk and at the food counter.<br/>
                      Scanning it reveals your UserID; coordinators use it to look up your events and meal.
                    </div>
                    <div style="font-size:11px;color:#E5BD00;margin-top:10px;line-height:1.5;font-weight:700;">
                      This QR is your pass for the whole day. It stays the same as you add events —
                      you will not be sent a new one. Save the attached PNG to your phone.
                    </div>
                    <div style="font-size:11px;color:#0FA9C6;margin-top:6px;line-height:1.5;font-weight:700;">
                      Your payment is verified, so this pass is active and will open the gate.
                    </div>
                  </td></tr>
                </table>
                <div style="text-align:center;margin:22px 0 10px 0;">
                  <a href="${whatsappUrl}" style="display:inline-block;background-color:#25D366;color:#08090A;font-weight:800;font-size:13px;text-decoration:none;padding:12px 22px;border-radius:8px;text-transform:uppercase;font-family:monospace;">
                    JOIN THE PARTICIPANTS WHATSAPP GROUP &rarr;
                  </a>
                  <div style="font-size:11px;color:#B8B8B2;margin-top:8px;">All schedule changes and reminders go there first.</div>
                </div>
                <div style="text-align:center;margin:10px 0 20px 0;">
                  <a href="${loginUrl}" style="display:inline-block;background-color:#0FA9C6;color:#08090A;font-weight:800;font-size:13px;text-decoration:none;padding:12px 22px;border-radius:8px;text-transform:uppercase;font-family:monospace;">
                    ${loginLabel} &rarr;
                  </a>
                </div>
                <div style="background-color:#17181C;border-left:3px solid #0FA9C6;padding:12px 14px;border-radius:4px;">
                  <div style="font-size:11px;font-weight:700;color:#0FA9C6;text-transform:uppercase;margin-bottom:4px;">${closingTitle}</div>
                  <div style="font-size:12px;color:#B8B8B2;line-height:1.6;">
                    ${closingText}
                  </div>
                </div>
              </td>
            </tr>
            <tr>
              <td style="background-color:#08090A;padding:16px 20px;text-align:center;border-top:1px solid #23262D;">
                <p style="margin:0;font-size:10px;color:#71717A;font-family:monospace;">
                  ZINNIA 2026 &bull; Department of Computer Science and Engineering<br/>
                  Government College of Engineering, Erode &bull; Support: zinnia2026@gcee.ac.in
                </p>
              </td>
            </tr>
          </table>
        </td></tr>
      </table>
    </body>
    </html>
    `;
}

async function _sendMasterQrEmail(participant, { on_spot = false } = {}) {
  const recipient = (participant.email || '').trim();
  const userId = (participant.user_id || '').trim().toUpperCase();
  const name = participant.name || 'Participant';

  if (!recipient || !userId) {
    return { success: false, status: 'SKIPPED', error: 'Missing email or UserID.' };
  }

  if (smtpUnconfigured()) {
    const message = `SMTP is not configured. Master QR email was not sent to ${recipient}.`;
    const simulated = (process.env.ALLOW_EMAIL_SIMULATION || 'false').toLowerCase() === 'true';
    console.log(`[${simulated ? 'Email Sim' : 'SMTP Error'}] ${message}`);
    return {
      success: false,
      status: simulated ? 'SIMULATED_NOT_SENT' : 'FAILED',
      recipient,
      error: message,
    };
  }

  const loginUrl = `${APP_BASE_URL}/participant/login?user_id=${userId}`;
  const whatsappUrl = PARTICIPANTS_WHATSAPP_GROUP_URL;
  const pngBytes = await generateQrPngBytes(userId);

  const closing = on_spot
    ? 'You registered at the on-spot desk. Registration on the website has\nclosed - to add or change an event, come back to the desk.'
    : 'Nothing is left to do. If you have not picked all your events yet you\nstill can - the catalog stays open on your dashboard until each event\ncloses.';

  const textContent = `
ZINNIA 2026 - PAYMENT CONFIRMED
Government College of Engineering, Erode

Hello ${name},

Your payment has been verified and your registration is fully confirmed.

YOUR USERID: ${userId}
(This is how you log in, and how teammates add you to their team.)

Your master QR is attached to this email. Show it at the gate, at every
event desk and at the food counter. Scanning it reveals your UserID.

This QR is your pass for the whole day. It stays the same as you add
events - you will not be sent a new one. Save the attached PNG to your
phone. Your payment is verified, so this pass is active and will open
the gate.

Join the participants WhatsApp group:
${whatsappUrl}

Log in to your dashboard:
${loginUrl}

${closing}
    `;

  try {
    const transport = createTransport();
    await transport.sendMail({
      from: SMTP_FROM,
      to: recipient,
      subject: `Payment confirmed — your Zinnia 2026 UserID is ${userId}, master QR inside`,
      text: textContent,
      html: generateMasterQrEmailHtml(name, userId, loginUrl, whatsappUrl, 'cid:master_qr', on_spot),
      attachments: [
        {
          filename: `zinnia2026-${userId}.png`,
          content: pngBytes,
          contentType: 'image/png',
          cid: 'master_qr',
          contentDisposition: 'inline',
        },
        {
          filename: `zinnia2026-master-qr-${userId}.png`,
          content: pngBytes,
          contentType: 'image/png',
          contentDisposition: 'attachment',
        },
      ],
    });
    console.log(`[Email] Master QR sent to ${recipient} for ${userId}`);
    return { success: true, status: 'SENT', recipient };
  } catch (e) {
    console.log(`[SMTP Error] Master QR email to ${recipient} failed: ${e?.message || e}`);
    return { success: false, status: 'FAILED', recipient, error: String(e?.message || e) };
  }
}

function foodLabel(foodPreference) {
  const norm = String(foodPreference || '')
    .toUpperCase()
    .replace(/-/g, '_');
  return norm === 'NON_VEG' || norm === 'NONVEG' ? 'Non-veg' : 'Veg';
}

export function generateJuniorInviteEmailHtml(name, food, passCode, qrCid = 'cid:junior_qr') {
  const safeName = htmlEscape(name);
  const isNonVeg = String(food || '').toLowerCase().includes('non');
  const foodBadgeBg = isNonVeg ? '#D51F55' : '#10B981';
  const foodBadgeText = isNonVeg ? '#FFFFFF' : '#090A0B';
  const foodBadgeIcon = isNonVeg ? '🍗' : '🥗';
  const foodBadgeLabel = isNonVeg ? 'NON-VEG' : 'VEG';

  const display = "'Arial Black','Arial Bold',Gadget,Arial,sans-serif";
  const sans = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Zinnia 2026 — your invite and lunch pass</title>
</head>
<body style="margin:0;padding:0;background-color:#07090E;font-family:${sans};color:#E4E4E7;">
  <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color:#07090E;padding:32px 10px;">
    <tr><td align="center">
      <table width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#0F1218;border:1px solid #1E2433;border-radius:18px;overflow:hidden;box-shadow:0 12px 40px rgba(0,0,0,0.6);">
        <tr>
          <td style="height:4px;background-color:#E5BD00;background-image:linear-gradient(90deg, #0FA9C6 0%, #E5BD00 50%, #1570EF 100%);font-size:0;line-height:0;">&nbsp;</td>
        </tr>
        <tr>
          <td style="background-color:#0B0D12;background-image:radial-gradient(rgba(255,255,255,0.13) 1.5px, transparent 1.6px);background-size:12px 12px;padding:28px 20px 24px 20px;text-align:center;border-bottom:1px solid #1A2333;">
            <h1 style="margin:0;font-family:${display};font-size:38px;font-weight:900;line-height:1.1;letter-spacing:1px;color:#FFFFFF;text-transform:uppercase;white-space:nowrap;text-shadow:3px 3px 0 #090A0B,5px 5px 0 #000000,0 0 22px rgba(60,231,255,0.45);">ZINNIA <span style="font-family:${display};font-size:38px;font-weight:900;letter-spacing:1px;color:#0FA9C6;vertical-align:baseline;text-shadow:3px 3px 0 #090A0B;">&#39;26</span></h1>
            <p style="margin:10px 0 0 0;font-family:${sans};font-size:12px;font-weight:800;color:#3CE7FF;letter-spacing:1.5px;text-transform:uppercase;text-shadow:1.5px 1.5px 0 #090A0B;">Department of Computer Science &amp; Engineering</p>
            <p style="margin:5px 0 0 0;font-family:${sans};font-size:12px;font-weight:800;color:#E5BD00;letter-spacing:1px;text-shadow:2px 2px 0 #090A0B;">Government College of Engineering, Erode</p>
          </td>
        </tr>
        <tr>
          <td style="padding:26px 24px 8px 24px;font-family:${sans};">
            <p style="margin:0 0 12px 0;font-family:${sans};font-size:15px;font-weight:700;color:#FFFFFF;">Dear <span style="color:#3CE7FF;">${safeName}</span>,</p>
            <p style="margin:0 0 10px 0;font-family:${sans};font-size:13px;color:#E4E4E7;line-height:1.7;">
              Warm wishes from your seniors &mdash; the final-year students of the Department of Computer Science &amp; Engineering.
            </p>
            <p style="margin:0 0 20px 0;font-family:${sans};font-size:13px;color:#E4E4E7;line-height:1.7;">
              We&rsquo;re happy to invite you to <strong style="color:#FFFFFF;">Zinnia 2026</strong>, our department symposium.
            </p>
            <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background:#131823;border-left:3px solid #0FA9C6;border-radius:8px;margin-bottom:24px;">
              <tr>
                <td style="padding:14px 18px;">
                  <div style="font-family:${sans};font-size:12px;font-weight:800;color:#F5D90A;letter-spacing:1px;text-transform:uppercase;margin-bottom:8px;">
                    &#128197; Thursday, 24 September 2026
                  </div>
                  <div style="font-family:${sans};font-size:12.5px;color:#D4D4D8;line-height:1.9;">
                    <span style="color:#3CE7FF;font-weight:800;">&bull;</span> <strong style="color:#FFFFFF;">9:00 AM</strong> &mdash; Inauguration at the Auditorium<br/>
                    <span style="color:#3CE7FF;font-weight:800;">&bull;</span> <strong style="color:#FFFFFF;">1:00 &ndash; 2:00 PM</strong> &mdash; Lunch <span style="color:#A8A8AC;">(show the QR pass at the food counter)</span>
                  </div>
                </td>
              </tr>
            </table>
            <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color:#141417;border:3px solid #E5BD00;border-radius:4px;box-shadow:6px 6px 0 #0FA9C6;text-align:center;margin-bottom:24px;">
              <tr>
                <td style="padding:24px 18px 20px 18px;">
                  <div style="display:inline-block;background-color:#FFFFFF;border:3px solid #090A0B;padding:10px;box-shadow:5px 5px 0 #E5BD00;">
                    <img src="${qrCid}" alt="Lunch pass &mdash; ${passCode}" width="190" height="190" style="display:block;width:190px;height:190px;" />
                  </div>
                  <div style="margin-top:18px;">
                    <div style="font-family:${sans};font-size:16px;font-weight:800;color:#FFFFFF;margin-bottom:8px;">${safeName}</div>
                    <div style="display:inline-block;background-color:${foodBadgeBg};border:2px solid #090A0B;color:${foodBadgeText};font-family:${sans};font-size:12px;font-weight:800;letter-spacing:1px;padding:4px 12px;border-radius:8px;box-shadow:3px 3px 0 #090A0B;">${foodBadgeIcon} ${foodBadgeLabel}</div>
                  </div>
                  <div style="margin-top:16px;">
                    <span style="font-family:${sans};font-size:12px;color:#A8A8AC;">Pass code: </span>
                    <span style="font-family:${sans};font-size:16px;font-weight:800;letter-spacing:1.5px;color:#E5BD00;">${passCode}</span>
                  </div>
                </td>
              </tr>
              <tr>
                <td style="background-color:#090A0B;border-top:3px solid #E5BD00;padding:8px 14px;font-family:${sans};font-size:11px;color:#E5BD00;">
                  Single-use food counter token &bull; Scan once at lunch
                </td>
              </tr>
            </table>
            <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background:#131823;border-left:3px solid #0FA9C6;border-radius:8px;margin-bottom:20px;">
              <tr>
                <td style="padding:14px 18px;font-family:${sans};font-size:12.5px;color:#D4D4D8;line-height:1.9;">
                  <span style="font-family:${sans};font-size:12px;font-weight:800;color:#F5D90A;letter-spacing:1px;text-transform:uppercase;">&#128161; Keep it safe:</span>
                  Please download the QR code and keep it safe on your phone &mdash; it&rsquo;s your lunch pass at the counter.
                </td>
              </tr>
            </table>
            <p style="margin:0 0 18px 0;font-family:${sans};font-size:13px;color:#E4E4E7;line-height:1.7;">
              We&rsquo;re looking forward to having you with us.
            </p>
            <p style="margin:0 0 22px 0;font-family:${sans};font-size:13px;color:#E4E4E7;line-height:1.7;border-top:1px solid #1E2433;padding-top:14px;">
              With warm regards,<br/>
              <strong style="font-size:15px;color:#F5D90A;">Team Zinnia 2026</strong><br/>
              <span style="font-size:11px;color:#A8A8AC;">Final Year, CSE</span>
            </p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>
    `;
}

async function _sendJuniorInviteEmail(junior) {
  const recipient = (junior.email || '').trim();
  const passCode = (junior.pass_code || '').trim().toUpperCase();
  const name = (junior.name || '').trim() || 'Friend';
  const food = foodLabel(junior.food_preference);

  if (!recipient || !passCode) {
    return { success: false, status: 'SKIPPED', error: 'Missing email or pass code.' };
  }
  if (/[,;<>()"\s]/.test(recipient) || !recipient.includes('@')) {
    return {
      success: false,
      status: 'FAILED',
      recipient,
      error: 'The address is not a single email address.',
    };
  }
  if (smtpUnconfigured()) {
    return {
      success: false,
      status: 'FAILED',
      recipient,
      error: 'SMTP is not configured, so the invite was not sent.',
    };
  }

  const pngBytes = await generateQrPngBytes(passCode);

  const textContent = `Dear ${name},

Warm wishes from your seniors - the final-year students of the Department of Computer Science & Engineering.

We're happy to invite you to Zinnia 2026, our department symposium.

Thursday, 24 September 2026
  * 9:00 AM - Inauguration at the Auditorium
  * 1:00 - 2:00 PM - Lunch (show the QR pass at the food counter)

[ QR PASS - attached ]
${name} · ${food} · Pass code: ${passCode}

Please download the QR code and keep it safe on your phone - it's your lunch pass at the counter.

We're looking forward to having you with us.

With warm regards,
Team Zinnia 2026
Final Year, CSE
`;

  try {
    const pool = getInvitePool();
    await pool.sendMail({
      from: SMTP_FROM,
      to: recipient,
      subject: `Zinnia 2026 — your invite and lunch pass, ${name}`,
      text: textContent,
      html: generateJuniorInviteEmailHtml(name, food, passCode),
      attachments: [
        {
          filename: `zinnia2026-${passCode}.png`,
          content: pngBytes,
          contentType: 'image/png',
          cid: 'junior_qr',
          contentDisposition: 'inline',
        },
        {
          filename: `zinnia2026-lunch-pass-${passCode}.png`,
          content: pngBytes,
          contentType: 'image/png',
          contentDisposition: 'attachment',
        },
      ],
    });
    console.log(`[Email] Junior invite sent to ${recipient} for ${passCode}`);
    return { success: true, status: 'SENT', recipient };
  } catch (e) {
    console.log(`[SMTP Error] Junior invite to ${recipient} failed: ${e?.message || e}`);
    return { success: false, status: 'FAILED', recipient, error: String(e?.message || e) };
  }
}

export async function sendRegistrationCompleteEmail(participant) {
  const recipient = (participant.email || '').trim();
  const name = participant.name || 'Participant';
  const userId = (participant.user_id || '').trim().toUpperCase();
  if (!recipient) return false;

  const loginUrl = `${APP_BASE_URL}/participant/login?user_id=${userId}`;
  const eventsUrl = `${APP_BASE_URL}/participant/dashboard`;

  const html = `
    <div style="font-family:Arial,sans-serif;background:#08090A;color:#EEEEEA;padding:24px;">
      <h2 style="color:#E5BD00;margin:0 0 8px 0;">You&#39;re registered for Zinnia 2026!</h2>
      <p style="color:#B8B8B2;">Hello ${name}, your registration is complete and your payment
      reference has been recorded. Nothing else is needed from you to secure your place.</p>

      <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background:#08090A;
      border:2px solid #E5BD00;border-radius:12px;text-align:center;margin:20px 0;">
        <tr><td style="padding:18px 16px;">
          <div style="font-size:11px;font-family:monospace;color:#B8B8B2;font-weight:700;
          letter-spacing:2px;text-transform:uppercase;">YOUR USERID</div>
          <div style="font-size:32px;font-family:monospace;font-weight:900;color:#E5BD00;
          letter-spacing:3px;margin-top:6px;">${userId}</div>
          <div style="font-size:11px;color:#B8B8B2;margin-top:8px;line-height:1.5;">
            This is how you log in, and how teammates add you to their team.<br/>
            Keep this email &mdash; you need this ID to get back in.
          </div>
        </td></tr>
      </table>

      <p style="color:#B8B8B2;"><strong style="color:#EEEEEA;">Pick your events now.</strong>
      All nine events are open to you immediately &mdash; log in to browse the catalog, create or
      join teams, and register for the events you want. Popular events fill up, so it is worth
      doing this early.</p>

      <p style="margin:20px 0;">
        <a href="${eventsUrl}" style="background:#0FA9C6;color:#08090A;font-weight:bold;
        text-decoration:none;padding:12px 22px;display:inline-block;">Choose your events</a>
      </p>

      <p style="color:#B8B8B2;">Log in any time with your UserID at
      <a href="${loginUrl}" style="color:#0FA9C6;font-weight:bold;">${APP_BASE_URL}/participant/login</a>.
      There is no password: we email a 6-digit code to this address to confirm it is you.</p>

      <p style="color:#71767B;font-size:13px;border-top:1px solid #23262D;padding-top:14px;
      margin-top:22px;">One thing still to come: once the treasurer confirms your payment we will
      email your master QR entry pass and the participants&#39; WhatsApp group link. Both will also
      appear on your dashboard. Until then you can carry on registering for events as normal.</p>
    </div>
    `;

  const textContent = `
ZINNIA 2026 - YOU'RE REGISTERED!
Government College of Engineering, Erode

Hello ${name},

Your registration is complete and your payment reference has been recorded.
Nothing else is needed from you to secure your place.

YOUR USERID: ${userId}
(This is how you log in, and how teammates add you to their team. Keep this
email - you need this ID to get back in.)

PICK YOUR EVENTS NOW
All nine events are open to you immediately. Log in to browse the catalog,
create or join teams, and register for the events you want. Popular events
fill up, so it is worth doing this early.

Choose your events: ${eventsUrl}

Log in any time with your UserID at ${APP_BASE_URL}/participant/login
There is no password: we email a 6-digit code to this address to confirm it
is you.

Still to come: once the treasurer confirms your payment we will email your
master QR entry pass and the participants' WhatsApp group link. Both will also
appear on your dashboard. Until then you can carry on registering for events
as normal.
    `;

  return sendSimpleEmail(
    recipient,
    "You're registered for Zinnia 2026 - pick your events now",
    html,
    textContent
  );
}
