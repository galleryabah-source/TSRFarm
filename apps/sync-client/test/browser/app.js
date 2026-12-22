import { BrowserSyncController } from "/dist/browser-controller.js";
import { mountBrowserSyncPanel } from "/dist/sync-panel.js";

const tenantSelect = document.querySelector("#tenant");
const root = document.querySelector("#sync-root");

const mounted = mountBrowserSyncPanel(root, onStatus => new BrowserSyncController({
  baseUrl: window.location.origin,
  getActiveSession: async () => ({
    tenantId: tenantSelect.value,
    subjectId: "browser-e2e-user",
    getAccessToken: async () => "browser-e2e-token",
    getDeviceCredential: async () => "browser-e2e-device-credential",
    // The outbox is empty in this harness; production apps inject their API client.
    sendBatch: async () => []
  }),
  onStatus
}));

tenantSelect.addEventListener("change", () => mounted.controller.stop());
window.addEventListener("pagehide", () => mounted.dispose(), { once: true });
