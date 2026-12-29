export {
  REDACTED_SECRET,
  WindowControlController,
  isControlConsequential,
  type WindowDescriptor,
  type UiaControl,
  type WindowBinding,
  type ApprovalRequest,
  type UserApprovalHandler,
  type NativeWindowsBackend,
} from "./controller.ts";

export { NativeRustWindowsBackend } from "./native-backend.ts";
export { MockWindowHarnessBackend } from "./mock-backend.ts";
