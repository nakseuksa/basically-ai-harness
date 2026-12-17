import type { Provider } from "@earendil-works/pi-ai";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";

export function createOpenRouterProvider(): Provider {
  return openrouterProvider();
}
