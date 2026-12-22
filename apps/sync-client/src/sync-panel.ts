import { BrowserSyncController, type BrowserSyncStatus } from "./browser-controller.js";

export type BrowserSyncPanelFactory = (
  onStatus: (status: BrowserSyncStatus) => void
) => BrowserSyncController;

export type MountedBrowserSyncPanel = {
  controller: BrowserSyncController;
  dispose(): void;
};

function message(status: BrowserSyncStatus): string {
  switch (status.status) {
    case "idle": return "Sinkronisasi belum dijalankan.";
    case "offline": return "Tidak ada koneksi internet. Data lokal tetap tersimpan.";
    case "session-required": return "Silakan masuk dan pilih kebun/tenant terlebih dahulu.";
    case "running": return "Sinkronisasi sedang berjalan…";
    case "busy": return "Perangkat atau tab lain sedang melakukan sinkronisasi.";
    case "paused": return "Sinkronisasi dijeda sementara. Jalankan kembali untuk melanjutkan.";
    case "complete": return "Sinkronisasi selesai.";
    case "session-changed": return "Akun atau tenant berubah. Sinkronisasi dihentikan demi keamanan data.";
    case "error": return "Sinkronisasi gagal: " + status.message;
  }
}

/**
 * Mounts a small accessible sync control into an application-owned DOM node.
 * Authentication, tenant selection, and API transport remain host-application
 * responsibilities and are injected through the controller factory.
 */
export function mountBrowserSyncPanel(
  root: HTMLElement,
  createController: BrowserSyncPanelFactory
): MountedBrowserSyncPanel {
  const document = root.ownerDocument;
  const section = document.createElement("section");
  section.setAttribute("aria-label", "Status sinkronisasi TSRFarm");
  section.className = "tsrfarm-sync-panel";

  const heading = document.createElement("h2");
  heading.textContent = "Sinkronisasi data";
  heading.className = "tsrfarm-sync-panel__heading";

  const status = document.createElement("p");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  status.dataset.syncStatus = "idle";
  status.textContent = message({ status: "idle" });

  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Sinkronkan sekarang";
  button.className = "tsrfarm-sync-panel__button";

  section.append(heading, status, button);
  root.replaceChildren(section);

  const controller = createController(next => {
    status.dataset.syncStatus = next.status;
    status.textContent = message(next);
    button.disabled = next.status === "running";
  });

  const run = async () => {
    button.disabled = true;
    try {
      await controller.runOnce();
    } finally {
      if (status.dataset.syncStatus !== "running") button.disabled = false;
    }
  };

  const onClick = () => { void run(); };
  const onOnline = () => { void run(); };
  const onOffline = () => {
    status.dataset.syncStatus = "offline";
    status.textContent = message({ status: "offline" });
    button.disabled = false;
  };
  const onVisibility = () => {
    if (document.visibilityState === "visible" && (document.defaultView?.navigator.onLine ?? true)) {
      void run();
    }
  };

  button.addEventListener("click", onClick);
  document.defaultView?.addEventListener("online", onOnline);
  document.defaultView?.addEventListener("offline", onOffline);
  document.addEventListener("visibilitychange", onVisibility);

  return {
    controller,
    dispose() {
      button.removeEventListener("click", onClick);
      document.defaultView?.removeEventListener("online", onOnline);
      document.defaultView?.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisibility);
      controller.stop();
      root.replaceChildren();
    }
  };
}
