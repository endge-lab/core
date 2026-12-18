import type { SFCRenderInspectionSessionLike } from '@/features/core/modules/runtime/domain/sfc-render-inspection.type'

/**
 * Явно подключаемая фоновая inspection session для renderers без собственной session.
 *
 * Владелец session (например, локальный диагностический клиент) подключает её и обязан отключить.
 * Renderer, которому session передана явно (в том числе `null`), этот слот не читает.
 */
export class SFCRenderInspectionAttachment {
  private _session: SFCRenderInspectionSessionLike | null = null
  private readonly _listeners = new Set<() => void>()

  /**
   * Текущая подключённая session или `null`, когда инспекция выключена.
   */
  public get session(): SFCRenderInspectionSessionLike | null {
    return this._session
  }

  /**
   * Подключает session и возвращает отключение, которое снимает только эту session.
   */
  public attach(session: SFCRenderInspectionSessionLike): VoidFunction {
    if (this._session !== session) {
      this._session = session
      this._notify()
    }
    return () => this.detach(session)
  }

  /**
   * Снимает session, если она всё ещё подключена.
   */
  public detach(session: SFCRenderInspectionSessionLike): void {
    if (this._session !== session) {
      return
    }
    this._session = null
    this._notify()
  }

  /**
   * Подписывает renderer на смену подключённой session.
   */
  public subscribe(listener: () => void): VoidFunction {
    this._listeners.add(listener)
    return () => this._listeners.delete(listener)
  }

  private _notify(): void {
    for (const listener of [...this._listeners]) {
      listener()
    }
  }
}
