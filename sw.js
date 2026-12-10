/* 알림 띄우기 전용 (안드로이드 크롬은 알림에 서비스 워커가 필요함). 캐시 · 푸시 없음 */
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('notificationclick', function (e) {
    e.notification.close();
    e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
        for (var i = 0; i < list.length; i++) if ('focus' in list[i]) return list[i].focus();
        return self.clients.openWindow('./');
    }));
});
