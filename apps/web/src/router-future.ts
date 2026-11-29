/**
 * Route changes must render as transitions: App has a single Suspense boundary around all routes, and a transition keeps the
 * current screen up while a page's code loads instead of swapping in the fallback. Once React has shown a fallback it holds the
 * real content back for at least 300 ms, which made every reload and every first visit to a page wait that long.
 * Every router that renders App passes this, tests included. It lives apart from App.tsx so that file exports only components
 * and keeps Fast Refresh in development.
 */
export const ROUTER_FUTURE = { v7_startTransition: true } as const;
