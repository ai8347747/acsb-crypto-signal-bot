/* eslint-disable no-undef */
importScripts('https://www.gstatic.com/firebasejs/11.0.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/11.0.0/firebase-messaging-compat.js');

const firebaseConfig = {
  apiKey: "AIzaSyDhHSdiXu1fP5_oI-nwNq71iItE3TAVD1s",
  authDomain: "acsb-crypto-bot.firebaseapp.com",
  projectId: "acsb-crypto-bot",
  storageBucket: "acsb-crypto-bot.firebasestorage.app",
  messagingSenderId: "475088158364",
  appId: "1:475088158364:web:7feadc1242a22edd3cf759",
  measurementId: "G-ZWQH9S791F"
};

if (!firebase.apps.length) {
  firebase.initializeApp(firebaseConfig);
}

const messaging = firebase.messaging();

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

messaging.onBackgroundMessage((payload) => {
  const title =
    (payload && payload.notification && payload.notification.title) ||
    (payload && payload.data && payload.data.title) ||
    '🚀 ACSB Crypto Signal Alert';
  const body =
    (payload && payload.notification && payload.notification.body) ||
    (payload && payload.data && payload.data.body) ||
    'New real-time crypto market update from ACSB.';
  const targetUrl =
    (payload && payload.data && payload.data.url) ||
    (payload && payload.fcmOptions && payload.fcmOptions.link) ||
    '/';

  const options = {
    body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    vibrate: [200, 100, 200],
    tag: (payload && payload.data && payload.data.tag) || 'acsb-fcm-bg',
    renotify: true,
    requireInteraction: true,
    data: {
      url: targetUrl,
      ...(payload && payload.data ? payload.data : {})
    }
  };

  return self.registration.showNotification(title, options);
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const notifData = (event.notification && event.notification.data) || {};
  const rawUrl =
    notifData.url ||
    (notifData.FCM_MSG && notifData.FCM_MSG.data && notifData.FCM_MSG.data.url) ||
    (notifData.FCM_MSG && notifData.FCM_MSG.fcmOptions && notifData.FCM_MSG.fcmOptions.link) ||
    '/';
  const targetUrl = new URL(rawUrl, self.location.origin).href;

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windowClients) => {
      for (const client of windowClients) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          if (client.url !== targetUrl && 'navigate' in client) {
            try {
              await client.navigate(targetUrl);
            } catch {
              // Ignore navigation failure on non-navigable clients
            }
          }
          return client.focus();
        }
      }
      if (clients.openWindow) {
        return clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
