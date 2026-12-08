import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import * as z from 'zod'

import type { AiSettings, UpdateAiSettingsRequest } from '@oore/client/models'
import {
  useAiSettings,
  useTestAiSettings,
  useUpdateAiSettings,
} from '@/hooks/use-ai-explanations'
import { useAuthStore } from '@/stores/auth-store'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { FormActions } from '@/components/form-actions'
import {
  SettingsSection,
  SettingsSurface,
  SettingsSurfaceSeparator,
} from '@/components/settings/settings-section'
import { Row } from '@/components/layout/row'
import { Stack } from '@/components/layout/stack'

/** Claude models offered by name; anything else is typed in. */
export const CLAUDE_MODELS = {
  'claude-opus-5-5': 'Claude Opus 5.5',
  'claude-sonnet-5-5': 'Claude Sonnet 5.5',
  'claude-haiku-5-5': 'Claude Haiku 5.5',
} as const
const OTHER_MODEL = 'other'

const schema = z
  .object({
    enabled: z.boolean(),
    auto_explain: z.boolean(),
    provider: z.enum(['anthropic', 'openai_compatible']),
    claude_model: z.string(),
    model: z.string(),
    base_url: z.string(),
    api_key: z.string(),
    // The provider the saved key belongs to, or '' when none is saved.
    key_saved_for: z.string(),
  })
  .superRefine((value, context) => {
    const custom =
      value.provider === 'openai_compatible' ||
      value.claude_model === OTHER_MODEL
    if (custom && !value.model.trim()) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['model'],
        message: 'Enter a model ID.',
      })
    }
    const needsKey =
      value.enabled &&
      value.provider === 'anthropic' &&
      value.key_saved_for !== 'anthropic'
    if (needsKey && !value.api_key.trim()) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['api_key'],
        message: 'Enter an Anthropic API key.',
      })
    }
    if (value.provider === 'openai_compatible' && !value.base_url.trim()) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['base_url'],
        message: 'Enter the API address.',
      })
    }
  })

type Values = z.infer<typeof schema>

function toValues(settings: AiSettings): Values {
  const known = settings.model in CLAUDE_MODELS
  return {
    enabled: settings.enabled,
    auto_explain: settings.auto_explain,
    provider: settings.provider,
    claude_model:
      settings.provider === 'anthropic' && known ? settings.model : OTHER_MODEL,
    model: known && settings.provider === 'anthropic' ? '' : settings.model,
    base_url: settings.base_url ?? '',
    api_key: '',
    key_saved_for: settings.has_api_key ? settings.provider : '',
  }
}

function toRequest(values: Values, saved: AiSettings): UpdateAiSettingsRequest {
  const anthropic = values.provider === 'anthropic'
  const model =
    anthropic && values.claude_model !== OTHER_MODEL
      ? values.claude_model
      : values.model.trim()
  const request: UpdateAiSettingsRequest = {
    enabled: values.enabled,
    auto_explain: values.auto_explain,
    provider: values.provider,
    model,
  }
  // Anthropic sends no address: the server clears it when the provider
  // changes, and keeps a gateway address set through the API otherwise.
  const baseUrl = values.base_url.trim()
  if (!anthropic && baseUrl !== (saved.base_url ?? '')) {
    request.base_url = baseUrl
  }
  if (values.api_key.trim()) request.api_key = values.api_key.trim()
  return request
}

/** The owner's settings for explaining failed builds with a language model. */
export function AiExplanationsPanel() {
  const settingsQuery = useAiSettings()
  const update = useUpdateAiSettings()
  const test = useTestAiSettings()
  const isOwner = useAuthStore((s) => s.user?.role === 'owner')
  const settings = settingsQuery.data

  if (settingsQuery.error) return null

  return (
    <SettingsSection
      title="AI explanations"
      hint="Failed builds get a likely cause and fix from a language model you choose."
      meta={
        settings?.enabled
          ? `${settings.calls_today} of ${settings.daily_limit} calls today`
          : undefined
      }
    >
      {settingsQuery.isLoading || !settings ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <AiExplanationsForm
          key={settings.updated_at ?? 0}
          settings={settings}
          isOwner={isOwner}
          isSaving={update.isPending}
          isTesting={test.isPending}
          onSubmit={(values) =>
            update.mutate(toRequest(values, settings), {
              // The form remounts with the saved values (its key changes).
              onSuccess: () => toast.success('AI explanations saved.'),
              onError: (error) =>
                toast.error(`Failed to save AI explanations: ${error.message}`),
            })
          }
          onTest={() =>
            test.mutate(undefined, {
              onSuccess: (result) =>
                result.ok
                  ? toast.success(`${result.model ?? 'The model'} answered.`)
                  : toast.error(
                      `The provider did not answer: ${result.message ?? result.code ?? 'unknown error'}`,
                    ),
              onError: (error) =>
                toast.error(`Failed to test: ${error.message}`),
            })
          }
        />
      )}
    </SettingsSection>
  )
}

function AiExplanationsForm({
  settings,
  isOwner,
  isSaving,
  isTesting,
  onSubmit,
  onTest,
}: {
  settings: AiSettings
  isOwner: boolean
  isSaving: boolean
  isTesting: boolean
  onSubmit: (values: Values) => void
  onTest: () => void
}) {
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: toValues(settings),
  })
  const provider = useWatch({ control: form.control, name: 'provider' })
  const claudeModel = useWatch({ control: form.control, name: 'claude_model' })
  const enabled = useWatch({ control: form.control, name: 'enabled' })
  const anthropic = provider === 'anthropic'
  const disabled = !isOwner || isSaving
  // A new provider or address drops the saved key.
  const baseUrl = useWatch({ control: form.control, name: 'base_url' })
  const keyKept =
    settings.has_api_key &&
    provider === settings.provider &&
    (anthropic || baseUrl.trim() === (settings.base_url ?? ''))
  function changeProvider(next: Values['provider']) {
    form.setValue('provider', next, { shouldDirty: true })
    // Model IDs do not carry over between providers.
    const saved = next === settings.provider ? toValues(settings) : undefined
    form.setValue('claude_model', saved?.claude_model ?? 'claude-opus-5-5')
    form.setValue('model', saved?.model ?? '')
  }
  const keyPlaceholder = keyKept
    ? `Saved, ends in ${settings.api_key_last4 ?? '••••'}`
    : anthropic
      ? 'sk-ant-…'
      : 'Leave empty if the server needs none'

  return (
    <Form {...form}>
      <form
        onSubmit={form.handleSubmit(onSubmit)}
        className="flex flex-col gap-4"
      >
        <SettingsSurface className="flex flex-col gap-6">
          <FormField
            control={form.control}
            name="enabled"
            render={({ field }) => (
              <FormItem>
                <Row gap={3} className="justify-between">
                  <Stack gap={1}>
                    <FormLabel>Explain failed builds</FormLabel>
                    <p className="text-[13px] leading-snug text-muted-foreground">
                      {isOwner
                        ? 'Sends the failed step’s log, failed tests, and the app, branch and commit names to the provider.'
                        : 'Only the owner can change this.'}
                    </p>
                  </Stack>
                  <FormControl>
                    <Switch
                      checked={field.value}
                      onCheckedChange={field.onChange}
                      disabled={disabled}
                      aria-label="Explain failed builds"
                    />
                  </FormControl>
                </Row>
              </FormItem>
            )}
          />

          {enabled ? (
            <>
              <SettingsSurfaceSeparator />

              <FormField
                control={form.control}
                name="provider"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel hint="OpenAI-compatible covers OpenAI, OpenRouter and Ollama. A new provider needs its key again.">
                      Provider
                    </FormLabel>
                    <Select
                      value={field.value}
                      onValueChange={(next) =>
                        changeProvider(
                          next === 'anthropic'
                            ? 'anthropic'
                            : 'openai_compatible',
                        )
                      }
                      disabled={disabled}
                      items={{
                        anthropic: 'Anthropic (Claude)',
                        openai_compatible: 'OpenAI-compatible',
                      }}
                    >
                      <FormControl>
                        <SelectTrigger className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="anthropic">
                          Anthropic (Claude)
                        </SelectItem>
                        <SelectItem value="openai_compatible">
                          OpenAI-compatible
                        </SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {anthropic ? (
                <FormField
                  control={form.control}
                  name="claude_model"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel hint="Opus is the most thorough; Haiku is the cheapest.">
                        Model
                      </FormLabel>
                      <Select
                        value={field.value}
                        onValueChange={field.onChange}
                        disabled={disabled}
                        items={{
                          ...CLAUDE_MODELS,
                          [OTHER_MODEL]: 'Other model ID',
                        }}
                      >
                        <FormControl>
                          <SelectTrigger className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {Object.entries(CLAUDE_MODELS).map(([id, label]) => (
                            <SelectItem key={id} value={id}>
                              {label}
                            </SelectItem>
                          ))}
                          <SelectItem value={OTHER_MODEL}>
                            Other model ID
                          </SelectItem>
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              ) : null}

              {!anthropic || claudeModel === OTHER_MODEL ? (
                <FormField
                  control={form.control}
                  name="model"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{anthropic ? 'Model ID' : 'Model'}</FormLabel>
                      <FormControl>
                        <Input
                          {...field}
                          className="font-mono text-xs"
                          placeholder={anthropic ? 'claude-…' : 'Model ID'}
                          disabled={disabled}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              ) : null}

              {!anthropic ? (
                <FormField
                  control={form.control}
                  name="base_url"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel hint="Include the version path. Plain http works only on this Mac or the local network.">
                        API address
                      </FormLabel>
                      <FormControl>
                        <Input
                          {...field}
                          className="font-mono text-xs"
                          placeholder="https://api.openai.com/v1"
                          disabled={disabled}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              ) : null}

              <FormField
                control={form.control}
                name="api_key"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel hint="Stored encrypted and never shown again.">
                      API key
                    </FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        type="password"
                        autoComplete="off"
                        className="font-mono text-xs"
                        placeholder={keyPlaceholder}
                        disabled={disabled}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <SettingsSurfaceSeparator />

              <FormField
                control={form.control}
                name="auto_explain"
                render={({ field }) => (
                  <FormItem>
                    <Row gap={3} className="justify-between">
                      <FormLabel hint="Explains each new failure as it happens, up to 20 an hour, so the answer is ready when you open the build.">
                        Explain failures automatically
                      </FormLabel>
                      <FormControl>
                        <Switch
                          checked={field.value}
                          onCheckedChange={field.onChange}
                          disabled={disabled || !enabled}
                          aria-label="Explain failures automatically"
                        />
                      </FormControl>
                    </Row>
                  </FormItem>
                )}
              />
            </>
          ) : null}
        </SettingsSurface>
        {isOwner ? (
          <FormActions
            disabled={!form.formState.isDirty}
            disabledReason="No changes to save"
            isPending={isSaving}
            submitLabel="Save changes"
          >
            <Button
              type="button"
              variant="outline"
              disabled={
                form.formState.isDirty ||
                isTesting ||
                (anthropic ? !settings.has_api_key : !settings.base_url)
              }
              title={
                form.formState.isDirty ? 'Save first, then test' : undefined
              }
              onClick={onTest}
            >
              {isTesting ? 'Testing…' : 'Test'}
            </Button>
          </FormActions>
        ) : null}
      </form>
    </Form>
  )
}
