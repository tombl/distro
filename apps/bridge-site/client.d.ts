type GuestRequest = Pick<Request, "url" | "method" | "headers" | "body" | "signal">;

type Handler = ((request: GuestRequest) => Promise<Response>) &
  Partial<Pick<import("lowland/network").HttpHandler, "webSocket">>;

export interface GuestSiteOptions {
  hub: string;
  fetch(port: number): Handler;
}

export interface GuestSiteHandle {
  close(): void;
}

export function serveGuest(options: GuestSiteOptions): GuestSiteHandle;

/** Ready once the service worker has bound this handler. */
export function connectBridge(options: {
  origin: string;
  fetch: Handler;
}): GuestSiteHandle & { readonly ready: Promise<void> };
