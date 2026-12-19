const { cmd } = require('../command');
const {
  getViewOnceMedia,
  downloadViewOnceMessage
} = require('@whiskeysockets/baileys');

const MAX_VIEW_ONCE_BYTES = 12 * 1024 * 1024;

cmd({
  pattern: 'vv',
  desc: 'Recover a view-once photo, video or audio by replying with the command',
  category: 'owner',
  dontAddCommandList: true,
  filename: __filename
},
async (conn, mek, m, { from, reply, ownerJid, sessionState }) => {
  try {
    const contextInfo =
      mek.message?.extendedTextMessage?.contextInfo ||
      mek.message?.imageMessage?.contextInfo ||
      mek.message?.videoMessage?.contextInfo;

    const quotedMessage = contextInfo?.quotedMessage;
    const stanzaId = contextInfo?.stanzaId;

    if (!quotedMessage || !stanzaId) {
      return await reply('ℹ️ Reply directly to a view-once photo, video or audio with .vv.');
    }

    // Keep the full original WAMessage (including its key) in memory.
    // Nothing is downloaded or forwarded until the owner explicitly runs .vv.
    const cachedEntry = sessionState?.recentViewOnce?.get(from + ':' + stanzaId);
    const targetMessage = cachedEntry?.message || {
      key: {
        remoteJid: from,
        id: stanzaId,
        participant: contextInfo?.participant,
        fromMe: false
      },
      message: quotedMessage
    };

    const mediaInfo = getViewOnceMedia(targetMessage.message);
    if (!mediaInfo) {
      return await reply(
        '❌ The quoted message does not contain a supported view-once media payload. ' +
        'If WhatsApp delivered only a placeholder to this linked device, the original media is unavailable here.'
      );
    }

    // Use the Baileys fork's view-once downloader. It handles media re-upload
    // requests and the fork's supported view-once download path.
    const buffer = await downloadViewOnceMessage(conn, targetMessage);
    if (!buffer?.length) {
      throw new Error(
        'WhatsApp did not provide usable media keys for this message. ' +
        'Make sure Sierra MD is linked with the Android companion profile, then try a newly sent view-once message.'
      );
    }

    if (buffer.length > MAX_VIEW_ONCE_BYTES) {
      throw new Error('Media exceeds the 12 MB recovery limit.');
    }

    const destination = ownerJid || from;
    const mimetype = mediaInfo.media?.mimetype || undefined;
    const caption = mediaInfo.media?.caption || '👁️ View-once media recovered by Sierra MD';

    let payload;
    if (mediaInfo.type === 'image') {
      payload = { image: buffer, caption };
    } else if (mediaInfo.type === 'video' || mediaInfo.type === 'ptv') {
      payload = {
        video: buffer,
        caption,
        ...(mimetype ? { mimetype } : {}),
        ...(mediaInfo.type === 'ptv' ? { ptv: true } : {})
      };
    } else if (mediaInfo.type === 'audio') {
      payload = {
        audio: buffer,
        ptt: false,
        ...(mimetype ? { mimetype } : {})
      };
    } else {
      throw new Error('Unsupported view-once media type: ' + mediaInfo.type);
    }

    await conn.sendMessage(destination, payload, { quoted: mek });
    console.log('[VV] Manual recovery completed for message ' + stanzaId);

  } catch (err) {
    console.error('[VV Error]', err?.stack || err);
    await reply('❌ Error: ' + (err?.message || 'Could not recover this view-once media.'));
  }
});
