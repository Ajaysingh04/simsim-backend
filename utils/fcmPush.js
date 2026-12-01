// Lightweight FCM Push Notification helper (activates when FIREBASE_FCM_SERVER_KEY is configured)
export const sendFcmPush = async ({ token, title, body, data = {}, channelId = 'zelzi_order_alerts_v2' }) => {
  const serverKey = process.env.FIREBASE_FCM_SERVER_KEY;
  if (!serverKey || !token) return { skipped: true };

  try {
    const res = await fetch('https://fcm.googleapis.com/fcm/send', {
      method: 'POST',
      headers: {
        Authorization: `key=${serverKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        to: token,
        priority: 'high',
        notification: {
          title,
          body,
          sound: 'zelzi_order_siren',
          android_channel_id: channelId
        },
        data
      })
    });
    return await res.json();
  } catch (err) {
    console.warn('FCM push failed:', err.message);
    return { error: err.message };
  }
};
