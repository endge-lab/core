import type { EndgeAuthBootOptions } from '@/features/core/modules/auth/domain/types/auth-profile.types'

import type { EndgeBridgeBootOptions } from '@/features/core/modules/bridge/domain/bridge.type'
import type { EndgeCommandsBootOptions } from '@/features/core/modules/commands/types/command-executor.type'
import type { EndgeWorkspaceStateOptions } from '@/features/core/modules/context/domain/workspace-state.types'
import type { EndgeDomainBundle } from '@/features/core/modules/domain/types/document/domain-export.type'
import type { EndgeDomainProvider, EndgeMockContentLoader } from '@/features/core/modules/domain/types/document/domain-provider.type'
import type { ExecutionBundle } from '@/features/core/modules/program/domain/types/execution-bundle.types'
import type { EndgeExecutionContext } from '@/features/core/modules/runtime/domain/execution-context.types'
import type { ModuleArtifactLoader } from '@/features/core/modules/runtime/module/module-artifact'
import type { EndgeFederationContext } from '@/features/federation/types/federation.types'

// Источник получения доменных данных
// default - работа с внешним сервисом backend
// bundle - read-only работа с переносимым workspace snapshot
// plain - данные подтягиваются из файла
export type EndgeDataProvider
  = | 'default'
    | 'bundle'
    | 'plain'

// Конфигурация загрузки движка
// Определяет workspace, данные которого должны быть активированы из persisted Domain.
// Выборы динамических фасетов передаются отдельно через EndgeBootContext.context.
export interface EndgeLoadScope {
  workspaceIdentity?: string
}

export interface EndgeUIBootOptions {
  // Локаль host при отсутствии сохранённого выбора, если она доступна в Workspace.
  defaultLocale?: string
  // Тема host при отсутствии сохранённого выбора, если она доступна в Workspace.
  defaultTheme?: string
  // Локальный для host порядок fallback, когда настроенная реализация адаптера недоступна.
  adapterFallbackIds?: readonly string[]
}

export type EndgeBootMode = 'application' | 'debugger'

export interface EndgeBootContext extends EndgeFederationContext {
  // Стабильное имя приложения для локальных пользовательских настроек.
  appId?: string

  workspaceState?: EndgeWorkspaceStateOptions

  // Immutable lifecycle profile; application is the default.
  mode?: EndgeBootMode

  moduleLoader?: ModuleArtifactLoader
  // Shared module resources embedded into an autonomous delivery bundle.
  sharedModules?: import('@/features/core/modules/domain/shared-modules/shared-modules').EndgeLiveSharedModule[]
  deliveryProgram?: ExecutionBundle
  // Источник получения доменных данных
  dataProvider?: EndgeDataProvider

  // Граница загружаемого persisted Domain.
  scope: EndgeLoadScope

  // Структурный контекст, неизменяемый в течение полного lifecycle запуска и сборки.
  context?: Partial<EndgeExecutionContext>

  // Runtime/env vars, которые нужны ядру.
  vars: Record<string, unknown>

  // Локальная для host политика UI, не изменяющая сохранённую конфигурацию Workspace.
  ui?: EndgeUIBootOptions

  // Пространство имён браузерной сессии, принадлежащее host.
  auth?: EndgeAuthBootOptions

  // Optional host-owned bridge policy; отсутствие отключает соединения.
  bridge?: EndgeBridgeBootOptions

  // Host передаёт порт выбранного сеанса для удалённого исполнения команд в debugger mode.
  commands?: EndgeCommandsBootOptions

  // Для plain provider.
  plainSource?: unknown

  // Внешний источник live snapshot для default backend provider.
  domainProvider?: EndgeDomainProvider

  // Догружает содержимое Mock, если snapshot передал документы без него.
  mockContentLoader?: EndgeMockContentLoader

  // Переносимый read-only workspace snapshot для bundle provider.
  bundleSource?: EndgeDomainBundle

  // Для отмены долгой загрузки/сборки.
  signal?: AbortSignal
}
