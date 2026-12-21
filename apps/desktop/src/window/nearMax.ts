import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { PhysicalPosition, PhysicalSize } from "@tauri-apps/api/dpi";

/** Bord-à-bord exact avec l'écran et la barre des tâches (0 px de marge). */
export const EDGE_MARGIN = 0;

function isDiffuserClient(): boolean {
  return (
    typeof document !== "undefined" &&
    document.documentElement.getAttribute("data-diffuser") === "1"
  );
}

export async function applyNearMax(): Promise<void> {
  if (isDiffuserClient()) return;
  try {
    await invoke("fit_window_to_work_area");
    return;
  } catch {
    // Repli JS direct si la commande n'est pas disponible
  }
  try {
    const win = getCurrentWindow();
    if (await win.isMaximized()) await win.unmaximize();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = win as any;
    const monitor = (await w.currentMonitor?.()) ?? (await w.primaryMonitor?.());
    if (!monitor) return;
    const wa = monitor.workArea;
    await win.setPosition(
      new PhysicalPosition(wa.position.x + EDGE_MARGIN, wa.position.y + EDGE_MARGIN)
    );
    await win.setSize(
      new PhysicalSize(
        Math.max(900, wa.size.width - EDGE_MARGIN * 2),
        Math.max(600, wa.size.height - EDGE_MARGIN * 2)
      )
    );
  } catch {
    // best-effort
  }
}

export async function isFittedToWorkArea(): Promise<boolean> {
  if (isDiffuserClient()) return false;
  try {
    return await invoke<boolean>("is_window_work_area_fitted");
  } catch {
    try {
      return await getCurrentWindow().isMaximized();
    } catch {
      return false;
    }
  }
}

export async function toggleWorkAreaMaximize(): Promise<boolean> {
  if (isDiffuserClient()) return false;
  try {
    return await invoke<boolean>("toggle_window_work_area");
  } catch {
    try {
      const win = getCurrentWindow();
      await win.toggleMaximize();
      return await win.isMaximized();
    } catch {
      return false;
    }
  }
}
