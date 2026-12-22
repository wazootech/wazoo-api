import { Resend } from "resend";
import type { Bindings } from "../env";

/** sendOtpEmail sends a numeric code without logging it. */
export async function sendOtpEmail(
  email: string,
  otp: string,
  env: Bindings,
): Promise<void> {
  if (!/^\d+$/.test(otp)) throw new Error("Invalid verification code");
  if (!env.RESEND_API_KEY) throw new Error("RESEND_API_KEY is not configured");
  const resend = new Resend(env.RESEND_API_KEY);
  const from = env.OTP_FROM_ADDRESS ?? "Wazoo <noreply@mail.wazoo.dev>";

  await resend.emails.send({
    from,
    to: email,
    subject: "Your Wazoo verification code",
    html: `<p>Your verification code is: <strong>${otp}</strong></p><p>It expires in 5 minutes.</p>`,
  });
}
