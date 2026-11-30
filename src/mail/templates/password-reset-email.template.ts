/** Returns an HTML string for the password-reset email. */
export function buildPasswordResetEmailHtml(
  resetUrl: string,
  expiryMinutes: number,
): string {
  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Reset your Portvilla password</title>
  <style>
    body { font-family: Arial, sans-serif; background: #f4f4f4; margin: 0; padding: 0; }
    .container { max-width: 480px; margin: 40px auto; background: #fff;
                 border-radius: 8px; overflow: hidden; box-shadow: 0 2px 8px rgba(0,0,0,.1); }
    .header { background: #1a1a2e; color: #fff; padding: 24px; text-align: center; }
    .header h1 { margin: 0; font-size: 22px; letter-spacing: 1px; }
    .body { padding: 32px; text-align: center; }
    .button { display: inline-block; font-size: 16px; font-weight: 700; color: #fff !important;
              background: #1a1a2e; padding: 14px 28px; border-radius: 8px; margin: 24px 0;
              text-decoration: none; }
    .fallback { font-size: 12px; color: #888; word-break: break-all; }
    .note { font-size: 13px; color: #888; margin-top: 16px; }
    .footer { background: #f4f4f4; text-align: center; padding: 16px;
              font-size: 12px; color: #aaa; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header"><h1>Portvilla</h1></div>
    <div class="body">
      <p>Someone asked to reset the password for this account.</p>
      <a class="button" href="${resetUrl}">Set a new password</a>
      <p>This link expires in <strong>${expiryMinutes} minutes</strong> and works once.</p>
      <p class="fallback">If the button does not work, open this address:<br />${resetUrl}</p>
      <p class="note">If you did not ask for this, ignore this email. Your password stays the same.</p>
    </div>
    <div class="footer">&copy; ${new Date().getFullYear()} Portvilla. All rights reserved.</div>
  </div>
</body>
</html>
  `.trim();
}
