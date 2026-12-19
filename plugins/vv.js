const { cmd } = require('../command');
const {
  downloadContentFromMessage,
  normalizeMessageContent
} = require('@whiskeysockets/baileys');

const MAX_VIEW_ONCE_BYTES = 12 * 1024 * 1024;
const MAX_MESSAGE_UNWRAP_DEPTH = 8;

/**
 * Quoted WhatsApp messages can contain several nested wrappers. Unwrap them
 * before selecting the image/video node passed to Baileys' media downloader.
 */
function unwrapQuotedMessage(message) {
  let content = normalizeMessageContent(message) || message;

  for (let depth = 0; depth < MAX_MESSAGE_UNWRAP_DEPTH && content; depth++) {
    if (content.ephemeralMessage?.message) {
      content = content.ephemeralMessage.message;
      continue;
    }
    if (content.viewOnceMessage?.message) {
      content = content.viewOnceMessage.message;
      continue;
    }
    if (content.viewOnceMessageV2?.message) {
      content = content.viewOnceMessageV2.message;
      continue;
    }
    if (content.viewOnceMessageV2Extension?.message) {
      content = content.viewOnceMessageV2Extension.message;
      continue;
    }
    if (content.documentWithCaptionMessage?.message) {
      content = content.documentWithCaptionMessage.message;
      continue;
    }
    break;
  }

  return content || {};
}

function getQuotedMedia(quotedMessage) {
  // Try the raw quote first as well as Baileys' normalized representation.
  // This preserves media fields in cases where normalization changes wrappers.
  const candidates = [quotedMessage, normalizeMessageContent(quotedMessage)]
    .filter(Boolean);

  for (const candidate of candidates) {
    const payload = unwrapQuotedMessage(candidate);
    if (payload.imageMessage) {
      return { mediaType: 'image', media: payload.imageMessage };
    }
    if (payload.videoMessage) {
      return { mediaType: 'video', media: payload.videoMessage };
    }
  }

  return {};
}

cmd({
  pattern: 'vv',
  desc: 'Manual fallback for view-once recovery (automatic detection is enabled)',
  category: 'owner',
  dontAddCommandList: true,
  filename: __filename
},
async (conn, mek, m, { from, reply, ownerJid }) => {
  try {
    const contextInfo =
      mek.message?.extendedTextMessage?.contextInfo ||
      mek.message?.imageMessage?.contextInfo ||
      mek.message?.videoMessage?.contextInfo;

    const quotedMessage = contextInfo?.quotedMessage;

    if (!quotedMessage) {
      return await reply('ℹ️ Automatic view-once detection is enabled. For manual recovery, reply to a supported view-once photo or video.');
    }

    const { mediaType, media } = getQuotedMedia(quotedMessage);

    if (!media) {
      return await reply("❌ That doesn't seem to contain a supported photo or video. Try replying directly to the original view-once message.");
    }

    // Fail with a useful explanation rather than passing an incomplete node to
    // Baileys, which otherwise reports a generic missing URL/directPath error.
    if (!media.url && !media.directPath) {
      throw new Error(
        'The quoted media payload is incomplete: WhatsApp did not include a download URL or directPath. Automatic recovery may already have handled this message.'
      );
    }
    if (!media.mediaKey) {
      throw new Error(
        'The quoted media payload is missing its media key, so it cannot be decrypted. Automatic recovery may already have handled this message.'
      );
    }

    const stream = await downloadContentFromMessage(media, mediaType);
    const chunks = [];
    let total = 0;

    for await (const chunk of stream) {
      total += chunk.length;
      if (total > MAX_VIEW_ONCE_BYTES) {
        throw new Error('Media exceeds the 12 MB recovery limit.');
      }
      chunks.push(chunk);
    }

    if (!total) throw new Error('The media download was empty.');
    const buffer = Buffer.concat(chunks, total);

    // Send to owner's DM, not back to the original chat.
    const destination = ownerJid || from;
    await conn.sendMessage(destination, {
      [mediaType]: buffer,
      caption: '👁️ *View-once media recovered!*\\n📩 Sent to the configured owner DM.\\n\\n*Sierra MD* | Powered by Sierra Tech'
    }, { quoted: mek });

  } catch (e) {
    console.error('[VV Error]', e.message);
    await reply(`❌ Error: ${e.message}`);
  }
});
