import type { ModelRef, ProviderProfile } from '../../electron/vectorTypes'

export function eligibleDesktopModels(profiles: ProviderProfile[], uia: boolean | undefined) {
  return profiles.flatMap((profile) => profile.models.filter((model) => model.desktopTools && (model.images || uia))
    .map((model) => ({ ref: { providerId: profile.id, modelId: model.id }, model, provider: profile.name })))
}

export function selectDesktopReference(selection: ModelRef | null | undefined, activeChat: string | null,
  saved: ModelRef | null, defaultModel: ModelRef | undefined, unconnectedFallback: ModelRef | undefined) {
  if (selection !== undefined) return selection
  if (activeChat) return saved
  return defaultModel ?? unconnectedFallback
}
