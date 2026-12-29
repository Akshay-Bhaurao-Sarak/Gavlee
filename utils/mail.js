const nodemailer = require("nodemailer");

async function sendCode(email, code, reset = false) {
    const { SMTP_HOST: host, SMTP_PORT, SMTP_USER: user, SMTP_PASS: pass, SMTP_FROM: from } = process.env;
    const port = Number(SMTP_PORT || 587);
    if (!host || !user || !pass || !from || ![465, 587].includes(port)) {
        throw new Error("Missing or invalid SMTP configuration");
    }
    const transport = nodemailer.createTransport({
        host, port, secure: port === 465, requireTLS: true, auth: { user, pass },
        connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000,
    });
    await transport.sendMail({
        from, to: { address: email, name: "" },
        subject: reset ? "Reset your Gavlee password" : "Your Gavlee verification code",
        text: reset ? `Enter this password reset code in Gavlee within 10 minutes: ${code}. If you did not request this, ignore this message. Never share this code.` : `Your Gavlee code is ${code}. It expires in 10 minutes. Never share this code. If you did not request it, ignore this email.`,
    });
}
module.exports = { sendCode };
