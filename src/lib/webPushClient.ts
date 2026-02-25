"use client";

type PushStatus = {
  supported: boolean;
  permission: NotificationPermission | "unsupported";
  configured: boolean;
  enabledSubscriptions: number;
  totalSubscriptions: number;
  publicKey: string | null;
  deviceSubscribed: boolean;
};

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const output = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) output[i] = rawData.charCodeAt(i);
  return output;
}

function supportsWebPush(): boolean {
  return typeof window !== "undefined"
    && "serviceWorker" in navigator
    && "PushManager" in window
    && "Notification" in window;
}

async function fetchPushConfig(): Promise<{ configured: boolean; publicKey: string | null; enabledSubscriptions: number; totalSubscriptions: number }> {
  const res = await fetch("/api/me/notifications/push", {
    method: "GET",
    credentials: "include",
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`http_${res.status}`);
  const json = await res.json() as {
    configured?: boolean;
    publicKey?: string | null;
    enabledSubscriptions?: number;
    totalSubscriptions?: number;
  };
  return {
    configured: Boolean(json.configured),
    publicKey: json.publicKey ? String(json.publicKey) : null,
    enabledSubscriptions: Math.max(0, Number(json.enabledSubscriptions ?? 0)),
    totalSubscriptions: Math.max(0, Number(json.totalSubscriptions ?? 0)),
  };
}

async function getDeviceSubscriptionState(): Promise<boolean> {
  if (!supportsWebPush()) return false;
  const reg = await navigator.serviceWorker.getRegistration("/") ?? await navigator.serviceWorker.getRegistration();
  if (!reg) return false;
  const sub = await reg.pushManager.getSubscription().catch(() => null);
  return Boolean(sub);
}

export async function getWebPushClientStatus(): Promise<PushStatus> {
  if (!supportsWebPush()) {
    return {
      supported: false,
      permission: "unsupported",
      configured: false,
      enabledSubscriptions: 0,
      totalSubscriptions: 0,
      publicKey: null,
      deviceSubscribed: false,
    };
  }
  const remote = await fetchPushConfig().catch(() => ({
    configured: false,
    publicKey: null,
    enabledSubscriptions: 0,
    totalSubscriptions: 0,
  }));
  const deviceSubscribed = await getDeviceSubscriptionState().catch(() => false);
  return {
    supported: true,
    permission: Notification.permission,
    deviceSubscribed,
    ...remote,
  };
}

async function ensureRegistration(): Promise<ServiceWorkerRegistration> {
  return await navigator.serviceWorker.register("/sw.js", { scope: "/" });
}

export async function enableWebPushForCurrentDevice(): Promise<PushStatus> {
  if (!supportsWebPush()) {
    return {
      supported: false,
      permission: "unsupported",
      configured: false,
      enabledSubscriptions: 0,
      totalSubscriptions: 0,
      publicKey: null,
      deviceSubscribed: false,
    };
  }
  const remote = await fetchPushConfig();
  if (!remote.configured || !remote.publicKey) {
    return {
      supported: true,
      permission: Notification.permission,
      deviceSubscribed: false,
      ...remote,
    };
  }

  let permission = Notification.permission;
  if (permission === "default") {
    permission = await Notification.requestPermission();
  }
  if (permission !== "granted") {
    return {
      supported: true,
      permission,
      deviceSubscribed: false,
      ...remote,
    };
  }

  const reg = await ensureRegistration();
  let subscription = await reg.pushManager.getSubscription();
  if (!subscription) {
    subscription = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(remote.publicKey),
    });
  }

  const body = subscription.toJSON();
  const res = await fetch("/api/me/notifications/push", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ subscription: body }),
  });
  if (!res.ok) {
    throw new Error(`http_${res.status}`);
  }
  const saved = await res.json().catch(() => null) as { enabledSubscriptions?: number; totalSubscriptions?: number } | null;

  return {
    supported: true,
    permission,
    configured: remote.configured,
    publicKey: remote.publicKey,
    enabledSubscriptions: Math.max(0, Number(saved?.enabledSubscriptions ?? remote.enabledSubscriptions ?? 0)),
    totalSubscriptions: Math.max(0, Number(saved?.totalSubscriptions ?? remote.totalSubscriptions ?? 0)),
    deviceSubscribed: true,
  };
}

export async function disableWebPushForCurrentDevice(): Promise<PushStatus> {
  if (!supportsWebPush()) {
    return {
      supported: false,
      permission: "unsupported",
      configured: false,
      enabledSubscriptions: 0,
      totalSubscriptions: 0,
      publicKey: null,
      deviceSubscribed: false,
    };
  }
  const remote = await fetchPushConfig().catch(() => ({
    configured: false,
    publicKey: null,
    enabledSubscriptions: 0,
    totalSubscriptions: 0,
  }));
  const reg = await navigator.serviceWorker.getRegistration("/") ?? await navigator.serviceWorker.getRegistration();
  const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
  const endpoint = sub?.endpoint ? String(sub.endpoint) : null;

  await fetch("/api/me/notifications/push", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    credentials: "include",
    body: JSON.stringify(endpoint ? { endpoint } : { all: false }),
  }).catch(() => undefined);
  if (sub) {
    await sub.unsubscribe().catch(() => undefined);
  }

  const refreshed = await fetchPushConfig().catch(() => remote);
  return {
    supported: true,
    permission: Notification.permission,
    configured: refreshed.configured,
    publicKey: refreshed.publicKey,
    enabledSubscriptions: refreshed.enabledSubscriptions,
    totalSubscriptions: refreshed.totalSubscriptions,
    deviceSubscribed: false,
  };
}
