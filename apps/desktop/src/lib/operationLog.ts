import catalog from "../../../../services/cloud/diagnostic_catalog.json";

export function recordAction(action: keyof typeof catalog.ui, count?: number) {
  void window.desktop
    ?.request("diagnostics.ui", [{ action, count }])
    .catch(() => {});
}
