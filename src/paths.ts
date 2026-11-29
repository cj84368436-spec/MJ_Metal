/**
 * Deployment base handling.
 *
 * The apps-in-toss bundle is served from the root ("/"), while the GitHub
 * Pages preview lives under a sub path ("/MJ_Metal/"). Vite fills
 * `import.meta.env.BASE_URL` with the base used for the current build, so the
 * same source works for both without changing the routes.
 */
const raw = import.meta.env.BASE_URL || "/";
/** Base with no trailing slash: "" at the root, "/MJ_Metal" on Pages. */
export const basePath = raw.endsWith("/") ? raw.slice(0, -1) : raw;

/** A file in `public/` (e.g. "art/pack1.webp") under the current base. */
export function asset(file: string) {
  const root = raw.endsWith("/") ? raw : raw + "/";
  return root + file.replace(/^\//, "");
}

/** In-app route ("/library") to the address the browser should show. */
export function browserPath(route: string) {
  return basePath + (route.startsWith("/") ? route : "/" + route);
}

/** Address bar path and query back to an in-app route. */
export function appRoute(pathname: string, search = "") {
  let path = pathname;
  if (basePath && (path === basePath || path.startsWith(basePath + "/")))
    path = path.slice(basePath.length) || "/";
  return path + search;
}

export const currentRoute = () => appRoute(location.pathname, location.search);

/** Unwrap the guest invitation delivered by the Toss app or the console test QR. */
export function invitationFromLaunch(current: string, scheme?: string) {
  const page = new URL(current, "https://local.invalid");
  const roomPath = /^\/r\/[a-z0-9]{8}$/;
  if (page.pathname !== "/" && !roomPath.test(page.pathname)) return;
  if (page.searchParams.has("step") || page.searchParams.has("room") || page.searchParams.has("j")) return;

  let launch = page;
  if (scheme) {
    try {
      const url = new URL(scheme);
      if (["intoss:", "intoss-private:"].includes(url.protocol)
        && url.host === "secret-five" && roomPath.test(url.pathname)
        && (page.pathname === "/" || page.pathname === url.pathname)) launch = url;
    } catch { /* A regular web route can still carry the QR parameters. */ }
  }
  if (!roomPath.test(launch.pathname)) return;
  if (launch !== page && !launch.searchParams.has("j") && !launch.searchParams.has("queryParams")) return launch.pathname;
  let guest = launch.searchParams.get("j");
  if (!guest && launch.searchParams.has("queryParams")) {
    try {
      const params: unknown = JSON.parse(launch.searchParams.get("queryParams")!);
      if (params && typeof params === "object" && "j" in params && typeof params.j === "string") guest = params.j;
    } catch { return; }
  }
  if (guest && /^[\w-]{43}$/.test(guest)) return launch.pathname + "?j=" + guest;
}
