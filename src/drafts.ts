import type { Stop } from './route';
import type { LatLng } from './s2';

const WAYFARER = 'https://wayfarer.scopely.com';
const WAIT_MS = 30_000;

export type DraftResult = 'ok' | 'silent' | 'busy' | 'blocked' | 'location' | 'login' | 'captcha' | 'failed';

/**
 * Pide al script de la pestaña de Wayfarer que guarde un borrador. Va de uno en
 * uno y siempre por un clic del usuario. Aquí no llega ninguna credencial.
 */
export class Drafter {
  private tab: Window | null = null;
  private wanted: { request: string; stop: Stop; user?: LatLng; taken: boolean } | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly onResult: (id: string, result: DraftResult) => void) {
    window.addEventListener('message', (e) => {
      if (e.origin !== WAYFARER) return;
      if (e.data?.type === 'poi-analyzer:wayfarer-ready') {
        this.tab = e.source as Window;
        this.post();
      }
      if (e.data?.type === 'poi-analyzer:draft-taken' && e.data.request === this.wanted?.request) {
        this.wanted!.taken = true;
      }
      if (e.data?.type === 'poi-analyzer:draft-result' && e.data.request === this.wanted?.request) {
        this.finish(e.data.result as DraftResult);
      }
    });
  }

  /** Id del sitio cuyo borrador se está guardando. */
  get saving(): string | undefined {
    return this.wanted?.stop.id;
  }

  async create(stop: Stop, locate: () => Promise<LatLng | undefined>): Promise<void> {
    if (this.wanted) return this.onResult(stop.id, 'busy');
    this.wanted = { request: `${Date.now()}-${stop.id}`, stop, taken: false };
    this.timer = setTimeout(() => this.finish('silent'), WAIT_MS);
    if (this.tab && !this.tab.closed) {
      // La pestaña de Wayfarer está oculta y ahí el navegador no da la ubicación: se toma en esta.
      this.wanted.user = await locate();
      this.post();
      return;
    }
    // Nada de esperas antes de abrir, o el navegador la tomaría por una ventana emergente.
    this.tab = window.open(`${WAYFARER}/submit`, 'poi-analyzer-wayfarer');
    if (!this.tab) this.finish('blocked');
  }

  private post(): void {
    const w = this.wanted;
    if (!w || w.taken) return;
    const { title, lat, lng } = w.stop;
    this.tab?.postMessage({ type: 'poi-analyzer:draft', request: w.request, draft: { title, lat, lng }, user: w.user }, WAYFARER);
  }

  private finish(result: DraftResult): void {
    const id = this.wanted?.stop.id;
    clearTimeout(this.timer);
    this.wanted = undefined;
    // Sin respuesta, esa pestaña puede no tener ya el script: la próxima vez se abre de nuevo.
    if (result === 'silent') this.tab = null;
    if (id) this.onResult(id, result);
  }
}
