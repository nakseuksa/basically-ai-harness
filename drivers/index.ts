export {
  attachToolCapabilities,
  ManagedDevice,
  type DeviceState,
  type KernelToolDefinition,
} from "./base/device.js";
export {
  ResourceTable,
  type ResourceOwnership,
  type ResourceSnapshot,
} from "./base/resource-table.js";
export {
  PlaywrightBrowserSession,
  type BrowserBackend,
  type BrowserSessionOptions,
} from "./browser/session.js";
export { BrowserDevice } from "./browser/driver.js";
export { createBrowserTools } from "./browser/tools.js";
export { WorkspaceDevice } from "./workspace/driver.js";
export {
  createReadOnlyWorkspaceTools,
  createWorkspaceTools,
} from "./workspace/tools.js";
