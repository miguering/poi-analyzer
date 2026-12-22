import type { LatLng } from './s2';

/** Wayfarer only checks a 10 km radius, so a fix from a while ago is still good. */
const FRESH_MS = 30 * 60_000;

let last: { at: LatLng; time: number } | undefined;
let problem = '';

/** Why the last attempt failed, in the words of the browser. */
export const locationProblem = () => problem;
export const recentLocation = () => (last && Date.now() - last.time < FRESH_MS ? last.at : undefined);

const ask = (options: PositionOptions) =>
  new Promise<LatLng>((done, fail) => {
    // The browser timeout does not run while the permission prompt is open or the tab is hidden.
    setTimeout(() => fail(new Error('no answer')), (options.timeout ?? 0) + 2000);
    navigator.geolocation.getCurrentPosition((p) => {
      last = { at: { lat: p.coords.latitude, lng: p.coords.longitude }, time: Date.now() };
      done(last.at);
    }, fail, options);
  });

/**
 * Computers have no GPS and often fail at high accuracy, so an approximate
 * position is requested at the same time and used if the precise one does not come.
 */
export async function locate(): Promise<LatLng | undefined> {
  if (!navigator.geolocation) {
    problem = 'geolocation unavailable';
    return undefined;
  }
  const rough = ask({ enableHighAccuracy: false, timeout: 8000, maximumAge: FRESH_MS });
  rough.catch(() => {});
  try {
    return await ask({ enableHighAccuracy: true, timeout: 6000, maximumAge: 60_000 });
  } catch {
    try {
      return await rough;
    } catch (e) {
      const { code, message } = e as { code?: number; message: string };
      problem = `geolocation ${code ?? ''} ${message}`.replace(/\s+/g, ' ').trim();
      return undefined;
    }
  }
}

/** Gets the location ready before it is needed, without prompting for permission. */
export async function warmLocation(): Promise<void> {
  if (recentLocation()) return;
  const status = await navigator.permissions?.query({ name: 'geolocation' }).catch(() => undefined);
  if (status?.state === 'granted') await locate();
}
