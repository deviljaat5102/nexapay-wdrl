const API = "https://api.telegram.org";

// Best-effort duplicate-click guard for warm serverless instances.
const handledApprovals = new Set();

async function tg(method, token, body) {
  const r = await fetch(API + "/bot" + token + "/" + method, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  const d = await r.json();
  if (!d.ok) throw new Error(d.description || "Telegram API error");
  return d.result;
}

function reply(res, status, payload) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(payload));
}

function userName(m) {
  const o = m.forward_origin;
  if (o?.type === "user" && o.sender_user) {
    const u = o.sender_user;
    return [u.first_name, u.last_name].filter(Boolean).join(" ") || u.username || "Unknown Sender";
  }
  if (o?.type === "hidden_user" && o.sender_user_name) return o.sender_user_name;
  if (o?.type === "channel" && o.chat?.title) return o.chat.title;
  if (m.forward_sender_name) return m.forward_sender_name;
  if (m.from) {
    const sender = [m.from.first_name, m.from.last_name].filter(Boolean).join(" ");
    if (sender) return sender;
    if (m.from.username) return "@" + m.from.username;
  }
  const s = m.caption || m.text || "";
  const x = s.match(/(?:user|name)\s*[:：-]\s*([^\n]+)/i);
  return x?.[1]?.trim() || "Unknown Sender";
}

function amount(m) {
  const s = m.caption || m.text || "";
  const x = s.match(/(?:₹|rs\.?\s*)([0-9,]+(?:\.[0-9]{1,2})?)/i);
  return x ? "₹" + x[1] : "Not provided";
}

function channelCaption(m) {
  return [
    "🛡️ NEXAPAY | WITHDRAWAL DESK",
    "━━━━━━━━━━━━━━━━━━",
    "⏳ STATUS: PENDING VERIFICATION",
    "",
    "💰 Amount claimed: " + amount(m),
    "",
    "⚠️ Screenshot received. Payment is NOT confirmed by this bot.",
    "Please wait for an admin to verify the transaction independently.",
    "━━━━━━━━━━━━━━━━━━",
    "🔒 Secure • Transparent • Trusted",
    "🤖 NEXAPAY Automated System"
  ].join("\n");
}

export default async function handler(req, res) {
  if (req.method !== "POST") return reply(res, 405, { ok: false, error: "POST required" });

  const token = process.env.BOT_TOKEN;
  const channel = process.env.CHANNEL_ID;
  const secret = process.env.WEBHOOK_SECRET;
  const admin = process.env.ADMIN_ID;

  if (!token || !channel || !secret || !admin) {
    return reply(res, 500, { ok: false, error: "Missing BOT_TOKEN, CHANNEL_ID, WEBHOOK_SECRET or ADMIN_ID" });
  }
  if (req.headers["x-telegram-bot-api-secret-token"] !== secret) return reply(res, 401, { ok: false });

  try {
    const update = req.body || {};

    if (update.callback_query) {
      const q = update.callback_query;
      if (String(q.from?.id) !== String(admin)) {
        await tg("answerCallbackQuery", token, { callback_query_id: q.id, text: "Not authorized", show_alert: true });
        return reply(res, 200, { ok: true });
      }

      const match = /^(approve|reject):(\d+):(\d+)$/.exec(q.data || "");
      if (!match) {
        await tg("answerCallbackQuery", token, { callback_query_id: q.id, text: "Invalid action", show_alert: true });
        return reply(res, 200, { ok: true });
      }

      const action = match[1];
      const userId = match[2];
      const originalMessageId = Number(match[3]);
      const photo = q.message?.photo?.at(-1);
      if (!photo) {
        await tg("answerCallbackQuery", token, { callback_query_id: q.id, text: "Original screenshot not found", show_alert: true });
        return reply(res, 200, { ok: true });
      }

      // Acknowledge instantly, then lock the admin message before doing Telegram sends.
      const approvalKey = String(q.message.chat.id) + ":" + String(q.message.message_id);
      if (handledApprovals.has(approvalKey)) {
        await tg("answerCallbackQuery", token, { callback_query_id: q.id, text: "Already processing / completed" });
        return reply(res, 200, { ok: true });
      }
      handledApprovals.add(approvalKey);
      await tg("answerCallbackQuery", token, { callback_query_id: q.id, text: "Processing… buttons locked" });
      await tg("editMessageReplyMarkup", token, {
        chat_id: q.message.chat.id,
        message_id: q.message.message_id,
        reply_markup: { inline_keyboard: [] }
      });

      if (action === "approve") {
        // Re-post the approved screenshot with an explicit clickable user mention.
        // Telegram may hide native "Forwarded from" attribution due to the user's
        // privacy settings; a text_mention uses the known user ID instead.
        const user = await tg("getChat", token, { chat_id: userId });
        const displayName = [user.first_name, user.last_name].filter(Boolean).join(" ")
          || (user.username ? "@" + user.username : "Telegram user");
        const attribution = "Submitted by: " + displayName;
        await tg("sendPhoto", token, {
          chat_id: channel,
          photo: photo.file_id,
          caption: attribution,
          caption_entities: [{
            type: "text_mention",
            offset: "Submitted by: ".length,
            length: displayName.length,
            user: { id: Number(userId), is_bot: false, first_name: displayName }
          }]
        });
        await tg("sendMessage", token, {
          chat_id: channel,
          text: [
            "🛡️ NEXAPAY | WITHDRAWAL DESK",
            "━━━━━━━━━━━━━━━━━━",
            "✅ WITHDRAWAL APPROVED",
            "",
            "💳 Credit status: Verified by admin",
            "🏦 Payment method: Bank / UPI",
            "",
            "✅ The submitted withdrawal screenshot has been reviewed and approved.",
            "━━━━━━━━━━━━━━━━━━",
            "🔒 Secure • Transparent • Trusted",
            "🤖 NEXAPAY Automated System"
          ].join("\n")
        });
        await tg("sendMessage", token, { chat_id: userId, text: "✅ Your screenshot was approved and forwarded to the channel." });
        await tg("answerCallbackQuery", token, { callback_query_id: q.id, text: "Approved and forwarded" });
      } else {
        await tg("sendMessage", token, { chat_id: userId, text: "❌ Your screenshot was rejected by admin. Please contact support if you need help." });
        await tg("answerCallbackQuery", token, { callback_query_id: q.id, text: "Rejected" });
      }
      return reply(res, 200, { ok: true });
    }

    const m = update.message;
    if (!m) return reply(res, 200, { ok: true });

    if (m.chat?.type === "private" && m.text?.startsWith("/start")) {
      await tg("sendMessage", token, {
        chat_id: m.chat.id,
        text: "Welcome to NEXAPAY WDRL. Send your withdrawal screenshot here. It will be sent to an admin for approval before appearing in the channel."
      });
      return reply(res, 200, { ok: true });
    }

    const photo = m.photo?.at(-1);
    if (m.chat?.type !== "private" || !photo) {
      if (m.chat?.type === "private") {
        await tg("sendMessage", token, { chat_id: m.chat.id, text: "Please send a withdrawal screenshot as a photo." });
      }
      return reply(res, 200, { ok: true });
    }

    const name = userName(m);
    const amountText = amount(m);
    await tg("sendPhoto", token, {
      chat_id: admin,
      photo: photo.file_id,
      caption: [
        "🆕 NEW WITHDRAWAL SCREENSHOT",
        "Sender: " + name,
        "Amount claimed: " + amountText,
        "User ID: " + m.from.id,
        "",
        "Review the screenshot, then approve or reject."
      ].join("\n"),
      reply_markup: {
        inline_keyboard: [[
          { text: "✅ Bank/UPI Verified & Post", callback_data: "approve:" + m.from.id + ":" + m.message_id },
          { text: "❌ Reject", callback_data: "reject:" + m.from.id + ":" + m.message_id }
        ]]
      }
    });

    await tg("sendMessage", token, { chat_id: m.chat.id, text: "⏳ Screenshot received. It is waiting for admin approval. You will be notified after review." });
    return reply(res, 200, { ok: true });
  } catch (e) {
    console.error("Webhook error:", e);
    return reply(res, 500, { ok: false });
  }
}
