import { useEffect, useState } from "react";
import { Monitor } from "lucide-react";
import { cardRenderer, creationEntry, useRendererCalls, useRendererObject, type CreationInputProps, type RendererModule } from "@asterism-app/sdk/renderer";
import { defineMessages } from "@asterism-app/sdk/contracts";
import { builtin } from "@asterism-app/builtin-api/contracts";
import { CreationForm, Field, FieldLabel, Button } from "@asterism-app/sdk/ui";
import { CreateWindowTarget, WindowTargetResource, WindowTargetView, WindowTargetOwnerCall, WindowTargetPicker, type WindowTargetState, windowTargetCard } from "./contract.ts";

const messages = builtin.messages("en", defineMessages({
  label:{id:"windowTarget.label",defaultMessage:"Window Target"},
  description:{id:"windowTarget.description",defaultMessage:"Choose an exact desktop window, then authorize read-only or guarded interaction."},
  create:{id:"windowTarget.create",defaultMessage:"Create unbound card"},
}));
function WindowCreation({busy, resolve, cancel}: CreationInputProps<{title?:string;hwnd:string;titlePattern:string;linkMode?:WindowTargetState["linkMode"]}>) {
  const calls = useRendererCalls();
  const [windows,setWindows] = useState<{hwnd:string;title:string}[]>([]);
  const [selected,setSelected] = useState("");
  const [error,setError] = useState("");
  const refresh = () => { setError(""); void calls.invoke(WindowTargetPicker, {}, {}).then(result => {setWindows(result.windows);setSelected("");if(!result.ok)setError(result.message ?? "Window picker unavailable.");}).catch(() => setError("Window picker unavailable.")); };
  useEffect(refresh, []);
  return <CreationForm busy={busy} submitLabel={messages.create} onCancel={cancel} onSubmit={async () => {const target=windows.find(w=>w.hwnd===selected);if(!target){setError("Select an exact window first.");return false;}return resolve({hwnd:target.hwnd,titlePattern:target.title || "Untitled window",title:`Window: ${target.title || target.hwnd}`.slice(0,160),linkMode:"observe_only"});}}>
    <Field><FieldLabel>Window (no access granted yet)</FieldLabel><select value={selected} onChange={event=>setSelected(event.target.value)}><option value="">Select window</option>{windows.map(w=><option key={w.hwnd} value={w.hwnd}>{w.title || "Untitled"} ({w.hwnd})</option>)}</select></Field>
    <Button type="button" onClick={refresh}>Refresh windows</Button>{error && <p role="alert">{error}</p>}
  </CreationForm>;
}
function WindowTargetBody({data}:{data:WindowTargetState}) {
  const calls=useRendererCalls(), object=useRendererObject();
  const [status,setStatus]=useState("Checking owner grant…");
  const [busy,setBusy]=useState(false);
  const invoke=async (action:"status"|"bind"|"revoke"|"stop", mode?:"observe_only"|"interactive_guarded")=>{
    setBusy(true);
    try {const result=await calls.invoke(WindowTargetOwnerCall,{action,...(mode?{mode}:{})},{object:object.ref});setStatus(!result.ok?result.message??"Unavailable":result.stopped?"Stopped; restart private app to reset.":result.bound?"Owner-authorized":action==="stop"?"Global Stop activated; restart to reset.":"No active owner binding");}
    catch{setStatus("Desktop authority unavailable.");}finally{setBusy(false);}
  };
  useEffect(()=>{void invoke("status");},[object.ref.id,object.ref.sessionId]);
  return <div className="flex flex-col gap-2 p-3 text-sm"><div className="font-medium">{data.titlePattern}</div><div className="type-caption">{data.hwnd} · {status}</div><Button disabled={busy} onClick={()=>void invoke("bind","observe_only")}>Authorize read only</Button><Button disabled={busy} onClick={()=>void invoke("bind","interactive_guarded")}>Authorize guarded interaction</Button><Button disabled={busy} onClick={()=>void invoke("revoke")}>Revoke access</Button><Button variant="destructive" onClick={()=>void invoke("stop")}>Global Stop</Button><Button disabled={busy} onClick={()=>void invoke("status")}>Refresh status</Button></div>;
}
export default {
  resources:[{kind:WindowTargetResource.kind,label:messages.label,icon:<Monitor size={16}/>,card:windowTargetCard}],
  cards:[cardRenderer(WindowTargetView,{...windowTargetCard,Body:WindowTargetBody})],
  creations:[creationEntry(CreateWindowTarget,{id:"asterism.builtin/window-target.local",label:messages.label,description:messages.description,icon:<Monitor size={16}/>,group:"resources",InputView:WindowCreation,triggers:{menu:{}}})],
  tools:[],
} satisfies RendererModule;
