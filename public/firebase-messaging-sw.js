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

firebase.initializeApp(firebaseConfig);

const messaging = firebase.messaging();

messaging.onBackgroundMessage((payload) => {
  const title =
    (payload && payload.notification && payload.notification.title) ||
    (payload && payload.data && payload.data.title) ||
    '🚀 ACSB Crypto Signal Alert';
  const body =
    (payload && payload.notification && payload.notification.body) ||
    (payload && payload.data && payload.data.body) ||
    'New real-time crypto market update from ACSB.';

  const options = {
    body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    vibrate: [200, 100, 200],
    tag: (payload && payload.data && payload.data.tag) || 'acsb-fcm-bg',
    renotify: true,
    requireInteraction: true,
    data: {
      url: (payload && payload.data && payload.data.url) || '/',
      ...(payload && payload.data ? payload.data : {})
    }
  };

  return self.registration.showNotification(title, options);
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl =
    (event.notification && event.notification.data && event.notification.data.url) || '/';

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) {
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
