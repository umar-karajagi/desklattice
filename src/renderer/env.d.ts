import type { DesktopBridge } from "@asterism-app/runtime/shared/contracts";
import { desktopBridgeKey } from "@asterism-app/runtime/shared/core";
import type { DesktopControlBridge } from "../shared/desklattice-desktop";
declare global { interface Window { [desktopBridgeKey]: DesktopBridge; desklatticeDesktop?: DesktopControlBridge; } }
