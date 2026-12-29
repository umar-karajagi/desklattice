import { useRef, useState } from "react";
import { Monitor } from "lucide-react";
import { Button } from "@asterism-app/ui/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@asterism-app/ui/ui/dialog";
import { desktopWheelSteps, desktopWheelOutcomeMessage, type DesktopControlRequest, type DesktopControlResult } from "../../shared/desklattice-desktop.ts";

type ListedWindow = NonNullable<DesktopControlResult["windows"]>[number];
type Control = NonNullable<DesktopControlResult["controls"]>[number];
type Display = NonNullable<DesktopControlResult["displays"]>[number];

export function DesktopControl() {
  const bridge = window.desklatticeDesktop;
  const [open, setOpen] = useState(false);
  const requestEpoch = useRef(0);
  const [busy, setBusy] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [windows, setWindows] = useState<ListedWindow[]>([]);
  const [displays, setDisplays] = useState<Display[]>([]);
  const [selected, setSelected] = useState("");
  const [bound, setBound] = useState("");
  const [mode, setMode] = useState<"observe_only" | "interactive_guarded">("observe_only");
  const [controls, setControls] = useState<Control[]>([]);
  const [control, setControl] = useState("");
  const [value, setValue] = useState("");
  const [message, setMessage] = useState("Select an exact window to authorize.");
  if (!bridge) return null;

  async function refresh() {
    if (!bridge) return;
    const epoch = requestEpoch.current;
    setBusy(true);
    try {
      const [list, status] = await Promise.all([bridge.request({ action: "list" }), bridge.request({ action: "status" })]);
      if (epoch !== requestEpoch.current) return;
      setWindows(list.windows ?? []);
      setDisplays(list.displays ?? []);
      setStopped(status.stopped === true);
      if (!status.bound) { setBound(""); setControls([]); setControl(""); }
      if (!list.ok) setMessage(list.message ?? "Desktop inventory unavailable.");
    } catch { if (epoch === requestEpoch.current) setMessage("Desktop control connection unavailable."); }
    finally { if (epoch === requestEpoch.current) setBusy(false); }
  }

  async function run(request: DesktopControlRequest) {
    if (!bridge) return;
    const epoch = ++requestEpoch.current;
    const input = request.action === "click" || request.action === "type" || request.action === "scroll";
    setBusy(true);
    if (input) setMessage("DeskLattice requests focus of the authorized window. If Windows refuses, switch to it within 20 seconds; approve the action once. Type requires the exact focused edit; scroll requires the pointer inside the target.");
    try {
      const result = await bridge.request(request);
      if (epoch !== requestEpoch.current) return;
      if (request.action === "bind" || request.action === "revoke" || request.action === "stop") {
        setBound(request.action === "bind" && result.ok ? request.hwnd : "");
        setControls([]); setControl(""); setValue("");
      }
      if (request.action === "observe") { setControls(result.controls ?? []); setControl(""); }
      if (request.action === "type") setValue("");
      if (request.action === "stop" || result.stopped) setStopped(true);
      setMessage(result.ok
        ? request.action === "stop" ? "Global Stop active; restart DeskLattice to reset."
          : request.action === "bind" ? "Owner-authorized exact target."
          : request.action === "observe" ? "Current target controls read. Password fields are excluded from actions."
          : request.action === "capture" ? `Target frame verified: ${result.width} × ${result.height}. Only footprint/hash is returned.`
          : request.action === "scroll" ? desktopWheelOutcomeMessage(result.verifiedChanged)
          : input ? "Action completed; inspect the target to verify its intended outcome."
          : "Access revoked."
        : `${result.code ?? "Error"}: ${result.message ?? "Request refused."}`);
    } catch { if (epoch === requestEpoch.current) setMessage("Desktop control connection unavailable."); }
    finally { if (epoch === requestEpoch.current) setBusy(false); }
  }

  return <Dialog open={open} onOpenChange={next => {
    if (!next && busy) return;
    setOpen(next);
    if (next) void refresh();
    else { requestEpoch.current++; setBound(""); setControls([]); setControl(""); setValue(""); void bridge.request({ action: "revoke" }).catch(() => {}); }
  }}>
    <DialogTrigger asChild><Button variant="ghost" size="sm" aria-label="Desktop control"><Monitor /><span className="toolbar-label">Desktop</span></Button></DialogTrigger>
    <DialogContent className="max-w-2xl">
      <DialogHeader>
        <DialogTitle>Desktop control · 桌面控制</DialogTitle>
        <DialogDescription>Across desktop windows, not a canvas card. Owner chooses one eligible window at a time. No remote screen stream or elevated-window control.</DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 max-h-[65vh] overflow-y-auto">
        <div className="surface-group p-3 text-sm">
          <strong>Desktop overview</strong>
          <p>{displays.length} display(s) · {windows.length} eligible window(s)</p>
          <ul>{displays.map(d => <li key={d.id}>Display {d.id}: {d.width} × {d.height} at ({d.x}, {d.y})</li>)}</ul>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void refresh()}>Refresh inventory</Button>
        </div>
        <label className="grid gap-1 text-sm">Exact window
          <select className="border rounded p-2 bg-background" value={selected} disabled={busy || stopped} onChange={e => setSelected(e.target.value)}>
            <option value="">Select window</option>{windows.map(w => <option key={w.hwnd} value={w.hwnd}>{w.title || "Untitled"} ({w.hwnd})</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-sm">Authorization
          <select className="border rounded p-2 bg-background" value={mode} disabled={busy || stopped || !!bound} onChange={e => setMode(e.target.value === "interactive_guarded" ? "interactive_guarded" : "observe_only")}>
            <option value="observe_only">Read only</option><option value="interactive_guarded">Guarded interaction</option>
          </select>
        </label>
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy || stopped || !selected || bound === selected} onClick={() => void run({ action: "bind", hwnd: selected, mode })}>{bound ? "Switch target" : "Authorize exact window"}</Button>
          <Button variant="outline" disabled={stopped || !bound} onClick={() => void run({ action: "revoke" })}>Revoke</Button>
          <Button variant="destructive" onClick={() => void run({ action: "stop" })}>Global Stop · 停止</Button>
        </div>
        <div className="surface-group p-3 text-sm" aria-live="polite">
          <strong>{stopped ? "Stopped" : bound ? `Authorized: ${windows.find(w => w.hwnd === bound)?.title ?? bound}` : "Not authorized"}</strong>
          <p role="status">{message}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy || stopped || !bound} onClick={() => void run({ action: "observe" })}>Observe controls</Button>
          <Button variant="outline" disabled={busy || stopped || !bound} onClick={() => void run({ action: "capture" })}>Verify window frame</Button>
        </div>
        <label className="grid gap-1 text-sm">Observed control
          <select className="border rounded p-2 bg-background" value={control} disabled={busy || stopped || !bound} onChange={e => setControl(e.target.value)}>
            <option value="">Select control</option>{controls.filter(c => c.enabled && !c.isPassword).map(c => <option key={c.id} value={c.id}>{c.name || c.id} ({c.role})</option>)}
          </select>
        </label>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy || stopped || !bound || mode !== "interactive_guarded" || !control} onClick={() => void run({ action: "click", controlId: control })}>Guarded click</Button>
          <Button variant="outline" disabled={busy || stopped || !bound || mode !== "interactive_guarded"} onClick={() => void run({ action: "scroll", steps: desktopWheelSteps("up") })}>Scroll up</Button>
          <Button variant="outline" disabled={busy || stopped || !bound || mode !== "interactive_guarded"} onClick={() => void run({ action: "scroll", steps: desktopWheelSteps("down") })}>Scroll down</Button>
        </div>
        <label className="grid gap-1 text-sm">Non-sensitive text (cleared after request)
          <input className="border rounded p-2 bg-background" value={value} autoComplete="off" maxLength={4000} disabled={busy || stopped || !bound || mode !== "interactive_guarded"} onChange={e => setValue(e.target.value)} />
        </label>
        <Button variant="outline" disabled={busy || stopped || !bound || mode !== "interactive_guarded" || !control || !value} onClick={() => void run({ action: "type", controlId: control, text: value })}>Guarded type</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
